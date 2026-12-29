//! Translates jas event log lines to canonical events.
//! Messages, tool output, diffs and command arguments are never copied, except the message of a
//! failure.

use std::collections::HashSet;

use chrono::{DateTime, Duration, Utc};
use serde::Deserialize;
use serde_json::Value;

use crate::claude::url_host;
use crate::command_summary::summarize_command;
use crate::follow::{TimedEvent, Translate};
use crate::model::{ActivityState, EventKind, EventPayload};

/// jas logs a requested tool at once, and its start right after unless it has to ask first.
const APPROVAL_AFTER: Duration = Duration::seconds(1);
const EXIT_INTERRUPTED: i64 = 130;

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct Line {
    #[serde(rename = "type")]
    pub kind: String,
    pub ts: DateTime<Utc>,
    pub tool: Option<String>,
    pub call_id: Option<String>,
    pub args: Value,
    pub status: Option<String>,
    pub exit_code: Option<i64>,
    pub content: Value,
    pub output: Value,
    pub reason: Value,
}

#[derive(Deserialize)]
struct Call {
    tool_use_id: String,
    name: String,
    #[serde(default)]
    input: Value,
}

#[derive(Default)]
pub struct Translator {
    /// Headless runs cannot ask, so a late start never means a prompt there.
    headless: bool,
    turn_active: bool,
    /// Calls the model asked for that have not started yet.
    requested: Vec<Call>,
    running: HashSet<String>,
    last_change: DateTime<Utc>,
    waiting_reported: bool,
}

impl Translator {
    pub fn new(headless: bool) -> Self {
        Self { headless, ..Default::default() }
    }

    fn translate_line(&mut self, line: &Line) -> Option<(EventKind, EventPayload)> {
        self.track(line);
        let tool_payload = || EventPayload {
            tool_name: line.tool.clone(),
            target: line.tool.as_deref().and_then(|tool| safe_target(tool, &line.args)),
            ..Default::default()
        };
        let text = |value: &Value| value.as_str().map(str::to_string);
        let event = match line.kind.as_str() {
            "session_started" | "session_resumed" => {
                (EventKind::SessionStart, state(ActivityState::Idle))
            }
            "turn_started" | "approval" => (EventKind::StateChange, state(ActivityState::Thinking)),
            "tool_started" => (EventKind::ToolStart, tool_payload()),
            "tool_result" if line.status.as_deref() == Some("error") => {
                (EventKind::Error, EventPayload { error_message: text(&line.output), ..tool_payload() })
            }
            "tool_result" => (EventKind::ToolEnd, EventPayload::default()),
            "turn_ended" if matches!(line.exit_code, None | Some(0 | EXIT_INTERRUPTED)) => {
                (EventKind::StateChange, state(ActivityState::Idle))
            }
            "turn_ended" => {
                let error_message = text(&line.reason);
                (EventKind::Error, EventPayload { error_message, ..Default::default() })
            }
            "session_ended" => (EventKind::SessionEnd, EventPayload::default()),
            _ => return None,
        };
        Some(event)
    }

    fn track(&mut self, line: &Line) {
        match line.kind.as_str() {
            "turn_started" => self.turn_active = true,
            "assistant_message" => {
                self.turn_active = true;
                self.requested = requested_calls(&line.content);
            }
            "tool_started" => {
                self.turn_active = true;
                if let Some(id) = &line.call_id {
                    self.requested.retain(|call| call.tool_use_id != *id);
                    self.running.insert(id.clone());
                }
            }
            "tool_result" => {
                // Denied calls get a result without ever starting.
                if let Some(id) = &line.call_id {
                    self.requested.retain(|call| call.tool_use_id != *id);
                    self.running.remove(id);
                }
            }
            "approval" => {}
            "turn_ended" | "session_ended" => {
                self.turn_active = false;
                self.requested.clear();
                self.running.clear();
            }
            _ => return,
        }
        self.last_change = line.ts;
        self.waiting_reported = false;
    }

    /// Reports a tool that was requested but did not start, once per wait.
    fn check_approval(&mut self, now: DateTime<Utc>) -> Option<(EventKind, EventPayload)> {
        let blocked = !self.headless
            && !self.waiting_reported
            && self.running.is_empty()
            && now - self.last_change >= APPROVAL_AFTER;
        let call = self.requested.first().filter(|_| blocked)?;
        self.waiting_reported = true;
        let payload = EventPayload {
            tool_name: Some(call.name.clone()),
            target: safe_target(&call.name, &call.input),
            ..Default::default()
        };
        Some((EventKind::ApprovalRequested, payload))
    }
}

impl Translate for Translator {
    fn translate(&mut self, line: &str) -> Vec<TimedEvent> {
        let Ok(line) = serde_json::from_str::<Line>(line) else {
            return Vec::new();
        };
        let event = self.translate_line(&line);
        event.into_iter().map(|(kind, payload)| (line.ts, kind, payload)).collect()
    }

    fn turn_active(&self) -> bool {
        self.turn_active
    }

    fn check_silence(&mut self, now: DateTime<Utc>) -> Option<(EventKind, EventPayload)> {
        self.check_approval(now)
    }
}

fn state(state: ActivityState) -> EventPayload {
    EventPayload { state: Some(state), ..Default::default() }
}

/// Other content blocks, such as text, do not match `Call` and are skipped.
fn requested_calls(content: &Value) -> Vec<Call> {
    let blocks = content.as_array().map(Vec::as_slice).unwrap_or_default();
    blocks.iter().filter_map(|block| Call::deserialize(block).ok()).collect()
}

/// Allowlist of displayable arguments; anything unknown yields `None`.
fn safe_target(tool: &str, args: &Value) -> Option<String> {
    let arg = |name: &str| args.get(name).and_then(Value::as_str);
    match tool {
        "shell" => summarize_command(arg("command")?),
        "web_fetch" => url_host(arg("url")?),
        "read" | "ls" | "grep" | "edit" | "write" => arg("path").map(str::to_string),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const T0: &str = "2026-01-01T00:00:00Z";

    fn line(kind: &str, extra: Value) -> Line {
        let mut value = json!({"type": kind, "ts": T0, "output": "hunter2", "text": "hunter2"});
        value.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        serde_json::from_value(value).unwrap()
    }

    fn request(calls: &[(&str, &str, Value)]) -> Line {
        let content: Vec<Value> = calls
            .iter()
            .map(|(id, name, input)| {
                json!({"type": "tool_use", "tool_use_id": id, "name": name, "input": input})
            })
            .collect();
        line("assistant_message", json!({ "content": content }))
    }

    fn after(seconds: i64) -> DateTime<Utc> {
        T0.parse::<DateTime<Utc>>().unwrap() + Duration::seconds(seconds)
    }

    type Row = (EventKind, Option<ActivityState>, Option<String>, Option<String>);

    fn row(event: Option<(EventKind, EventPayload)>) -> Option<Row> {
        event.map(|(kind, p)| (kind, p.state, p.tool_name, p.target))
    }

    fn state(state: ActivityState) -> Option<Row> {
        Some((EventKind::StateChange, Some(state), None, None))
    }

    #[test]
    fn maps_turns_and_tools() {
        let mut t = Translator::default();
        let mut run = |kind, extra| row(t.translate_line(&line(kind, extra)));
        assert_eq!(
            run("session_started", json!({})),
            Some((EventKind::SessionStart, Some(ActivityState::Idle), None, None))
        );
        assert_eq!(run("turn_started", json!({})), state(ActivityState::Thinking));
        assert_eq!(
            run("tool_started", json!({"tool": "shell", "args": {"command": "go test hunter2"}})),
            Some((EventKind::ToolStart, None, Some("shell".into()), Some("go test".into())))
        );
        assert_eq!(run("tool_result", json!({"status": "ok"})).unwrap().0, EventKind::ToolEnd);
        assert_eq!(run("tool_result", json!({"status": "denied"})).unwrap().0, EventKind::ToolEnd);
        assert_eq!(run("tool_result", json!({"status": "error"})).unwrap().0, EventKind::Error);
        assert_eq!(run("turn_ended", json!({"exit_code": 0})), state(ActivityState::Idle));
        assert_eq!(run("turn_ended", json!({"exit_code": 130})), state(ActivityState::Idle));
        assert_eq!(run("turn_ended", json!({"exit_code": 1})).unwrap().0, EventKind::Error);
        assert_eq!(run("session_ended", json!({})).unwrap().0, EventKind::SessionEnd);
        assert_eq!(run("usage", json!({})), None);
    }

    #[test]
    fn tracks_whether_a_turn_is_active() {
        let mut t = Translator::default();
        assert!(!t.turn_active());
        t.translate_line(&line("turn_started", json!({})));
        assert!(t.turn_active());
        t.translate_line(&line("turn_ended", json!({"exit_code": 0})));
        assert!(!t.turn_active());
    }

    #[test]
    fn requested_tool_that_does_not_start_is_waiting_for_approval() {
        let mut t = Translator::default();
        let args = json!({"command": "git push hunter2"});
        t.translate_line(&request(&[("a", "shell", args), ("b", "edit", json!({"path": "x.go"}))]));
        assert_eq!(row(t.check_approval(after(0))), None);
        assert_eq!(
            row(t.check_approval(after(1))),
            Some((EventKind::ApprovalRequested, None, Some("shell".into()), Some("git push".into())))
        );
        assert_eq!(row(t.check_approval(after(9))), None, "reported once");

        // While the first tool runs, the second is queued rather than waiting.
        assert_eq!(
            row(t.translate_line(&line("approval", json!({"call_id": "a"})))),
            state(ActivityState::Thinking)
        );
        t.translate_line(&line("tool_started", json!({"call_id": "a", "tool": "shell"})));
        assert_eq!(row(t.check_approval(after(9))), None);
        t.translate_line(&line("tool_result", json!({"call_id": "a", "status": "ok"})));
        assert_eq!(row(t.check_approval(after(9))).unwrap().2.as_deref(), Some("edit"));

        // A denied call gets a result without ever starting.
        t.translate_line(&line("tool_result", json!({"call_id": "b", "status": "denied"})));
        assert_eq!(row(t.check_approval(after(9))), None);
    }

    #[test]
    fn headless_runs_never_wait() {
        let mut t = Translator::new(true);
        t.translate_line(&request(&[("a", "shell", json!({}))]));
        assert_eq!(row(t.check_approval(after(9))), None);
    }

    #[test]
    fn only_safe_targets_are_exposed() {
        for (tool, args, target) in [
            ("read", json!({"path": "core/a.go"}), Some("core/a.go")),
            ("edit", json!({"path": "a.go", "new_string": "hunter2"}), Some("a.go")),
            ("grep", json!({"pattern": "hunter2"}), None),
            ("web_fetch", json!({"url": "https://u:hunter2@go.dev/x?hunter2"}), Some("go.dev")),
            ("web_search", json!({"query": "hunter2"}), None),
            ("research", json!({"prompt": "hunter2"}), None),
        ] {
            let started = line("tool_started", json!({"tool": tool, "args": args}));
            let event = row(Translator::default().translate_line(&started)).unwrap();
            assert_eq!(event.3.as_deref(), target, "{tool}");
        }
    }

    #[test]
    fn only_failures_carry_a_reason() {
        let mut t = Translator::default();
        let mut reason = |kind: &str, extra: Value| {
            t.translate_line(&line(kind, extra)).and_then(|(_, p)| p.error_message)
        };
        let failed = json!({"status": "error", "output": "no such file"});
        assert_eq!(reason("tool_result", failed).as_deref(), Some("no such file"));
        assert_eq!(reason("tool_result", json!({"status": "ok"})), None);
        let ended = |code: i64| json!({"exit_code": code, "reason": "timeout"});
        assert_eq!(reason("turn_ended", ended(7)).as_deref(), Some("timeout"));
        assert_eq!(reason("turn_ended", ended(0)), None);
        // An unexpected type must not drop the whole event.
        assert_eq!(reason("tool_result", json!({"status": "error", "output": {"a": 1}})), None);
    }
}
