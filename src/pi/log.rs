//! Translates Pi session log lines to canonical events.
//! Messages, thinking, tool output and command arguments are never copied, except the message of a
//! failure.

use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::Value;

use crate::command_summary::summarize_command;
use crate::follow::{TimedEvent, Translate};
use crate::model::{ActivityState, EventKind, EventPayload};

#[derive(Deserialize)]
struct Line {
    #[serde(rename = "type")]
    kind: String,
    timestamp: DateTime<Utc>,
    #[serde(default)]
    message: Message,
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Message {
    role: String,
    content: Value,
    stop_reason: Option<String>,
    tool_call_id: Option<String>,
    is_error: bool,
    error_message: Value,
}

#[derive(Deserialize)]
struct Call {
    id: String,
    name: String,
    #[serde(default)]
    arguments: Value,
}

type Event = (EventKind, EventPayload);

#[derive(Default)]
pub struct Translator {
    turn_active: bool,
    /// Calls without a result yet. The first one is shown on the desk.
    unfinished: Vec<Call>,
}

impl Translate for Translator {
    fn translate(&mut self, line: &str) -> Vec<TimedEvent> {
        let Ok(line) = serde_json::from_str::<Line>(line) else {
            return Vec::new();
        };
        let events = match (line.kind.as_str(), line.message.role.as_str()) {
            ("session", _) => vec![(EventKind::SessionStart, state(ActivityState::Idle))],
            ("message", "user") => {
                self.turn_active = true;
                vec![(EventKind::StateChange, state(ActivityState::Thinking))]
            }
            ("message", "assistant") => self.answer(&line.message),
            ("message", "toolResult") => self.finish_call(&line.message),
            _ => Vec::new(),
        };
        events.into_iter().map(|(kind, payload)| (line.timestamp, kind, payload)).collect()
    }

    fn turn_active(&self) -> bool {
        self.turn_active
    }
}

impl Translator {
    fn answer(&mut self, message: &Message) -> Vec<Event> {
        let stop_reason = message.stop_reason.as_deref();
        self.turn_active = stop_reason == Some("toolUse");
        self.unfinished = if self.turn_active { calls(&message.content) } else { Vec::new() };
        match stop_reason {
            Some("toolUse") => self.start_first().into_iter().collect(),
            Some("error") => {
                let error_message = message.error_message.as_str().map(str::to_string);
                vec![(EventKind::Error, EventPayload { error_message, ..Default::default() })]
            }
            _ => vec![(EventKind::StateChange, state(ActivityState::Idle))],
        }
    }

    fn finish_call(&mut self, message: &Message) -> Vec<Event> {
        let id = message.tool_call_id.as_deref();
        let Some(index) = self.unfinished.iter().position(|call| Some(call.id.as_str()) == id)
        else {
            return Vec::new();
        };
        let finished = self.unfinished.remove(index);
        let mut events = Vec::new();
        if message.is_error {
            let error_message = text(&message.content);
            events.push((EventKind::Error, EventPayload { error_message, ..finished.payload() }));
        }
        // Calls can finish out of order; only the shown one changes the desk.
        if index == 0 {
            events.extend(self.start_first());
        }
        if events.is_empty() && self.unfinished.is_empty() {
            events.push((EventKind::ToolEnd, EventPayload::default()));
        }
        events
    }

    fn start_first(&self) -> Option<Event> {
        self.unfinished.first().map(|call| (EventKind::ToolStart, call.payload()))
    }
}

impl Call {
    fn payload(&self) -> EventPayload {
        EventPayload {
            tool_name: Some(self.name.clone()),
            target: self.safe_target(),
            ..Default::default()
        }
    }

    /// Allowlist of displayable arguments; anything unknown yields `None`.
    fn safe_target(&self) -> Option<String> {
        let arg = |name: &str| self.arguments.get(name).and_then(Value::as_str);
        match self.name.as_str() {
            "bash" => summarize_command(arg("command")?),
            "read" | "edit" | "write" | "grep" | "find" | "ls" => arg("path").map(str::to_string),
            _ => None,
        }
    }
}

fn state(state: ActivityState) -> EventPayload {
    EventPayload { state: Some(state), ..Default::default() }
}

fn text(content: &Value) -> Option<String> {
    let blocks = content.as_array()?;
    let texts: Vec<&str> = blocks.iter().filter_map(|block| block["text"].as_str()).collect();
    (!texts.is_empty()).then(|| texts.join("\n"))
}

/// Other content blocks, such as text, do not match `Call` and are skipped.
fn calls(content: &Value) -> Vec<Call> {
    let blocks = content.as_array().map(Vec::as_slice).unwrap_or_default();
    blocks.iter().filter_map(|block| Call::deserialize(block).ok()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{ActivityState, EventKind};
    use serde_json::{json, Value};

    type Row = (EventKind, Option<ActivityState>, Option<String>, Option<String>);

    fn run(translator: &mut Translator, message: Value) -> Vec<Row> {
        let line = json!({
            "type": "message", "timestamp": "2026-01-01T00:00:00.5Z", "message": message,
        });
        rows(translator.translate(&line.to_string()))
    }

    fn rows(events: Vec<TimedEvent>) -> Vec<Row> {
        events.into_iter().map(|(_, kind, p)| (kind, p.state, p.tool_name, p.target)).collect()
    }

    fn assistant(stop_reason: &str, calls: &[(&str, &str, Value)]) -> Value {
        let mut content = vec![json!({"type": "text", "text": "hunter2"})];
        content.extend(calls.iter().map(|(id, name, arguments)| {
            json!({"type": "toolCall", "id": id, "name": name, "arguments": arguments})
        }));
        json!({"role": "assistant", "stopReason": stop_reason, "content": content})
    }

    fn result(id: &str, tool: &str, is_error: bool) -> Value {
        json!({"role": "toolResult", "toolCallId": id, "toolName": tool, "isError": is_error,
               "content": [{"type": "text", "text": "hunter2"}]})
    }

    fn state(state: ActivityState) -> Row {
        (EventKind::StateChange, Some(state), None, None)
    }

    fn tool(kind: EventKind, name: &str, target: Option<&str>) -> Row {
        (kind, None, Some(name.into()), target.map(Into::into))
    }

    const END: Row = (EventKind::ToolEnd, None, None, None);

    #[test]
    fn maps_a_turn() {
        let mut t = Translator::default();
        let header = r#"{"type":"session","timestamp":"2026-01-01T00:00:00Z","cwd":"/w"}"#;
        assert_eq!(
            rows(t.translate(header)),
            [(EventKind::SessionStart, Some(ActivityState::Idle), None, None)]
        );
        assert_eq!(
            run(&mut t, json!({"role": "user", "content": "hunter2"})),
            [state(ActivityState::Thinking)]
        );
        assert!(t.turn_active());
        let call = ("a", "bash", json!({"command": "npm test hunter2"}));
        assert_eq!(
            run(&mut t, assistant("toolUse", &[call])),
            [tool(EventKind::ToolStart, "bash", Some("npm test"))]
        );
        assert_eq!(run(&mut t, result("a", "bash", false)), [END]);
        assert_eq!(run(&mut t, assistant("stop", &[])), [state(ActivityState::Idle)]);
        assert!(!t.turn_active());
    }

    #[test]
    fn shows_the_first_unfinished_call() {
        let mut t = Translator::default();
        let read = |id, path| (id, "read", json!({ "path": path }));
        let calls = [read("a", "a.rs"), read("b", "b.rs"), read("c", "c.rs")];
        assert_eq!(
            run(&mut t, assistant("toolUse", &calls)),
            [tool(EventKind::ToolStart, "read", Some("a.rs"))]
        );
        // Calls can finish out of order.
        assert!(run(&mut t, result("b", "read", false)).is_empty());
        assert_eq!(
            run(&mut t, result("a", "read", false)),
            [tool(EventKind::ToolStart, "read", Some("c.rs"))]
        );
        assert_eq!(run(&mut t, result("c", "read", false)), [END]);
    }

    #[test]
    fn failures_and_aborts() {
        let mut t = Translator::default();
        run(&mut t, assistant("toolUse", &[("a", "edit", json!({"path": "x", "edits": []}))]));
        assert_eq!(
            run(&mut t, result("a", "edit", true)),
            [tool(EventKind::Error, "edit", Some("x"))]
        );
        assert_eq!(run(&mut t, assistant("aborted", &[])), [state(ActivityState::Idle)]);
        assert_eq!(run(&mut t, assistant("error", &[]))[0].0, EventKind::Error);
        assert!(!t.turn_active());
    }

    #[test]
    fn ignores_other_lines() {
        let mut t = Translator::default();
        assert!(run(&mut t, json!({"role": "system", "content": "hunter2"})).is_empty());
        assert!(run(&mut t, json!({"role": "bashExecution", "command": "hunter2"})).is_empty());
        assert!(t.translate(r#"{"type":"model_change"}"#).is_empty());
        assert!(t.translate("not json").is_empty());
    }

    #[test]
    fn unknown_tools_have_no_target() {
        let mut t = Translator::default();
        let call = ("a", "my_extension", json!({"path": "hunter2"}));
        assert_eq!(
            run(&mut t, assistant("toolUse", &[call])),
            [tool(EventKind::ToolStart, "my_extension", None)]
        );
    }

    #[test]
    fn only_failures_carry_a_reason() {
        let mut t = Translator::default();
        let mut reason = |message: Value| {
            let line = json!({"type": "message", "timestamp": "2026-01-01T00:00:00Z", "message": message});
            t.translate(&line.to_string()).into_iter().find_map(|(_, _, p)| p.error_message)
        };
        let calls = [("a", "ls", json!({})), ("b", "ls", json!({}))];
        assert_eq!(reason(assistant("toolUse", &calls)), None);
        assert_eq!(reason(result("a", "ls", false)), None);
        assert_eq!(reason(result("b", "ls", true)).as_deref(), Some("hunter2"));
        let mut failed = assistant("error", &[]);
        failed["errorMessage"] = json!("limit reached");
        assert_eq!(reason(failed).as_deref(), Some("limit reached"));
    }
}
