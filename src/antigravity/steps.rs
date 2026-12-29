//! Translates Antigravity transcript steps to canonical events.
//! Message text, thinking, tool output and file contents are never copied, except the message of a
//! failure.

use std::collections::VecDeque;

use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::{Map, Value};

use crate::command_summary::summarize_command;
use crate::model::{ActivityState, EventKind, EventPayload};

/// Everything after this line was printed by the command itself.
const OUTPUT_MARKER: &str = "Command output:\n";

#[derive(Debug, Deserialize)]
pub struct Step {
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default)]
    pub status: String,
    pub created_at: DateTime<Utc>,
    pub exit_code: Option<i64>,
    #[serde(default)]
    pub error: Value,
    #[serde(default)]
    pub content: Value,
    #[serde(default)]
    pub tool_calls: Vec<ToolCall>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ToolCall {
    pub name: String,
    #[serde(default)]
    pub args: Map<String, Value>,
}

impl Step {
    /// The reported error, or else what the failed command printed.
    fn error_message(&self) -> Option<String> {
        let printed = || Some(self.content.as_str()?.split_once(OUTPUT_MARKER)?.1);
        let message = self.error.as_str().or_else(printed)?;
        (!message.is_empty()).then(|| message.to_string())
    }
}

/// Follows one conversation. Tool calls are listed together but run one after another.
#[derive(Default)]
pub struct Translator {
    queue: VecDeque<ToolCall>,
}

impl Translator {
    pub fn translate(&mut self, step: Step) -> Vec<(EventKind, EventPayload)> {
        match step.kind.as_str() {
            "USER_INPUT" => {
                self.queue.clear();
                vec![state_change(ActivityState::Thinking)]
            }
            "PLANNER_RESPONSE" if step.tool_calls.is_empty() => {
                self.queue.clear();
                vec![state_change(ActivityState::Idle)]
            }
            "PLANNER_RESPONSE" => {
                self.queue = step.tool_calls.into();
                self.start_next().into_iter().collect()
            }
            "ERROR_MESSAGE" => {
                let error_message = step.error_message();
                vec![(EventKind::Error, EventPayload { error_message, ..Default::default() })]
            }
            "GENERIC" => self.finish_tool(&step),
            _ => Vec::new(),
        }
    }

    fn finish_tool(&mut self, step: &Step) -> Vec<(EventKind, EventPayload)> {
        let exit_code = step.exit_code;
        let failed = step.status == "ERROR" || exit_code.unwrap_or(0) != 0;
        let Some(finished) = self.queue.pop_front() else {
            return Vec::new();
        };
        let next = self.start_next();
        if failed {
            let payload = EventPayload {
                target: finished.safe_target(),
                description: finished.safe_description(),
                detail: finished.command_detail(),
                exit_code,
                error_message: step.error_message(),
                tool_name: Some(finished.name),
                ..Default::default()
            };
            return std::iter::once((EventKind::Error, payload)).chain(next).collect();
        }
        if next.is_none() && !is_bookkeeping(&finished.name) {
            return vec![(
                EventKind::ToolEnd,
                EventPayload {
                    exit_code,
                    ..Default::default()
                },
            )];
        }
        next.into_iter().collect()
    }

    /// Starts the call at the front of the queue, which stays there until its result arrives.
    fn start_next(&self) -> Option<(EventKind, EventPayload)> {
        let call = self.queue.front().filter(|call| !is_bookkeeping(&call.name))?;
        let payload = EventPayload {
            tool_name: Some(call.name.clone()),
            target: call.safe_target(),
            description: call.safe_description(),
            detail: call.command_detail(),
            ..Default::default()
        };
        Some((EventKind::ToolStart, payload))
    }
}

/// Progress notes the agent writes to its own UI, not work worth showing.
fn is_bookkeeping(tool: &str) -> bool {
    matches!(tool, "update_focus" | "update_steps")
}

fn state_change(state: ActivityState) -> (EventKind, EventPayload) {
    let payload = EventPayload { state: Some(state), ..Default::default() };
    (EventKind::StateChange, payload)
}

impl ToolCall {
    /// Absolute path of the file this call touches.
    pub fn path(&self) -> Option<String> {
        matches!(self.name.as_str(), "read_file" | "write_file" | "edit_file")
            .then(|| self.arg("Path"))
            .flatten()
    }

    /// Allowlist of displayable arguments; anything unknown yields `None`.
    fn safe_target(&self) -> Option<String> {
        match self.name.as_str() {
            "run_command" => summarize_command(&self.arg("CommandLine")?),
            "invoke_subagent" => self.arg("TypeName"),
            _ => self.path(),
        }
    }

    /// Allowlist of concise human descriptions (redacted before entering state).
    fn safe_description(&self) -> Option<String> {
        match self.name.as_str() {
            "run_command" => self.arg("toolSummary").filter(|s| !s.trim().is_empty()),
            "invoke_subagent" => self.arg("Role").filter(|s| !s.trim().is_empty()),
            "read_file" => match (self.int_arg("StartLine"), self.int_arg("EndLine")) {
                (Some(start), Some(end)) => Some(format!("lines {start}-{end}")),
                (Some(start), None) => Some(format!("from line {start}")),
                (None, Some(end)) => Some(format!("up to line {end}")),
                (None, None) => None,
            },
            _ => None,
        }
    }

    /// Loopback-only command preview (redacted by `redact_event` and stripped by hub on `--lan`).
    fn command_detail(&self) -> Option<String> {
        if self.name != "run_command" {
            return None;
        }
        self.arg("CommandLine").filter(|s| !s.trim().is_empty())
    }

    /// Values are JSON-encoded strings, except in some older transcripts.
    fn arg(&self, name: &str) -> Option<String> {
        let raw = self.args.get(name)?.as_str()?;
        Some(serde_json::from_str(raw).unwrap_or_else(|_| raw.to_string()))
    }

    fn int_arg(&self, name: &str) -> Option<u64> {
        let value = self.args.get(name)?;
        value
            .as_u64()
            .or_else(|| value.as_str()?.trim().parse::<u64>().ok())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn step(kind: &str, extra: Value) -> Step {
        let mut value = json!({
            "type": kind, "status": "DONE", "created_at": "2026-01-01T00:00:00Z",
            "content": "hunter2",
        });
        value.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        serde_json::from_value(value).unwrap()
    }

    fn calls(list: Value) -> Step {
        step("PLANNER_RESPONSE", json!({ "tool_calls": list }))
    }

    type Row = (EventKind, Option<ActivityState>, Option<String>, Option<String>);

    fn run(translator: &mut Translator, step: Step) -> Vec<Row> {
        translator
            .translate(step)
            .into_iter()
            .map(|(kind, p)| (kind, p.state, p.tool_name, p.target))
            .collect()
    }

    fn tool(name: &str, target: Option<&str>) -> Row {
        (EventKind::ToolStart, None, Some(name.into()), target.map(Into::into))
    }

    #[test]
    fn turns_start_thinking_and_end_idle() {
        let mut t = Translator::default();
        assert_eq!(
            run(&mut t, step("USER_INPUT", json!({}))),
            [(EventKind::StateChange, Some(ActivityState::Thinking), None, None)]
        );
        assert_eq!(
            run(&mut t, calls(json!([]))),
            [(EventKind::StateChange, Some(ActivityState::Idle), None, None)]
        );
        assert!(run(&mut t, step("SYSTEM_MESSAGE", json!({}))).is_empty());
    }

    #[test]
    fn listed_tools_run_one_after_another() {
        let mut t = Translator::default();
        // Argument values are JSON-encoded strings.
        let planned = calls(json!([
            {"name": "update_focus", "args": {"focus": "\"hunter2\""}},
            {"name": "run_command", "args": {"CommandLine": "\"cargo test hunter2\""}},
            {"name": "edit_file", "args": {"Path": "\"/w/a.rs\"", "Replacement": "\"hunter2\""}},
        ]));
        assert!(run(&mut t, planned).is_empty());
        let ok = || step("GENERIC", json!({}));
        assert_eq!(run(&mut t, ok()), [tool("run_command", Some("cargo test"))]);
        assert_eq!(
            run(&mut t, ok()),
            [tool("edit_file", Some("/w/a.rs"))]
        );
        assert_eq!(run(&mut t, ok()), [(EventKind::ToolEnd, None, None, None)]);
        assert!(run(&mut t, ok()).is_empty());
    }

    #[test]
    fn failures_are_errors() {
        for extra in [json!({"status": "ERROR"}), json!({"exit_code": 1})] {
            let mut t = Translator::default();
            run(&mut t, calls(json!([{"name": "run_command", "args": {}}])));
            assert_eq!(run(&mut t, step("GENERIC", extra))[0].0, EventKind::Error);
        }
        let mut t = Translator::default();
        assert_eq!(run(&mut t, step("ERROR_MESSAGE", json!({})))[0].0, EventKind::Error);
    }

    #[test]
    fn only_safe_targets_are_exposed() {
        for (name, args, target) in [
            ("search_web", json!({"query": "\"hunter2\""}), None),
            ("ask_question", json!({"questions": "[\"hunter2\"]"}), None),
            ("send_message", json!({"Message": "\"hunter2\""}), None),
            ("invoke_subagent", json!({"TypeName": "\"browser\"", "Prompt": "\"hunter2\""}), Some("browser")),
            ("read_file", json!({"Path": "/w/raw.rs"}), Some("/w/raw.rs")),
        ] {
            let mut t = Translator::default();
            let rows = run(&mut t, calls(json!([{"name": name, "args": args}])));
            assert_eq!(rows, [tool(name, target)]);
        }
    }

    #[test]
    fn populates_description_detail_and_exit_code() {
        let mut t = Translator::default();
        let start = t.translate(calls(json!([{
            "name": "run_command",
            "args": {
                "CommandLine": "\"cargo test --offline\"",
                "toolSummary": "\"Run Rust unit tests\"",
            }
        }])));
        assert_eq!(start.len(), 1);
        assert_eq!(start[0].1.target.as_deref(), Some("cargo test"));
        assert_eq!(start[0].1.description.as_deref(), Some("Run Rust unit tests"));
        assert_eq!(start[0].1.detail.as_deref(), Some("cargo test --offline"));

        let end = t.translate(step("GENERIC", json!({"exit_code": 0})));
        assert_eq!(end.len(), 1);
        assert_eq!(end[0].0, EventKind::ToolEnd);
        assert_eq!(end[0].1.exit_code, Some(0));

        let sub = t.translate(calls(json!([{
            "name": "invoke_subagent",
            "args": {"TypeName": "\"browser\"", "Role": "\"UI Verifier\""}
        }])));
        assert_eq!(sub[0].1.description.as_deref(), Some("UI Verifier"));
        let failed = t.translate(step("GENERIC", json!({"exit_code": 2})));
        assert_eq!(failed[0].0, EventKind::Error);
        assert_eq!(failed[0].1.exit_code, Some(2));
    }

    #[test]
    fn only_failures_carry_a_reason() {
        let reason = |kind: &str, extra: Value| {
            let mut t = Translator::default();
            t.translate(calls(json!([{"name": "run_command", "args": {}}])));
            t.translate(step(kind, extra)).into_iter().find_map(|(_, p)| p.error_message)
        };
        let command = "Completed At: now\nCommand exited with code 1.\nCommand output:\nno such file";
        assert_eq!(
            reason("GENERIC", json!({"exit_code": 1, "content": command})).as_deref(),
            Some("no such file")
        );
        assert_eq!(
            reason("GENERIC", json!({"status": "ERROR", "error": "denied"})).as_deref(),
            Some("denied")
        );
        assert_eq!(reason("GENERIC", json!({"exit_code": 0, "content": command})), None);
        // Text without the marker may be anything, so it is not shown.
        assert_eq!(reason("GENERIC", json!({"exit_code": 1})), None);
        let failed = json!({"error": "model overloaded"});
        assert_eq!(reason("ERROR_MESSAGE", failed).as_deref(), Some("model overloaded"));
        assert_eq!(reason("ERROR_MESSAGE", json!({"error": 5})), None);
    }
}
