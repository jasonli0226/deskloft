//! Claude Code adapter: maps hook payloads to canonical events.
//! Prompts, tool output and file contents are never copied, except the message of a failure.

use std::path::Path;

use axum::http::Uri;
use serde::Deserialize;
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::command_summary::summarize_command;
use crate::model::{ActivityState, EventKind, EventPayload};

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct HookInput {
    pub session_id: String,
    pub hook_event_name: String,
    pub cwd: Option<String>,
    pub source: Option<String>,
    pub tool_name: Option<String>,
    /// Missing in `PermissionRequest`.
    pub tool_use_id: Option<String>,
    pub mcp_server_name: Option<String>,
    pub tool_input: Value,
    pub is_interrupt: bool,
    /// Error text of a failed tool, or the error type of a failed turn.
    pub error: Value,
    pub error_details: Value,
    pub agent_id: Option<String>,
    pub agent_type: Option<String>,
}

/// One canonical event and the session it belongs to.
#[derive(Debug, PartialEq)]
pub struct MappedEvent {
    pub session_id: String,
    pub kind: EventKind,
    pub payload: EventPayload,
}

/// Hook events DeskLoft subscribes to; `install-hooks` registers exactly these.
pub const HOOK_EVENTS: &[&str] = &[
    "SessionStart",
    "UserPromptSubmit",
    "PreToolUse",
    "PermissionRequest",
    "PermissionDenied",
    "PostToolUse",
    "PostToolUseFailure",
    "PostToolBatch",
    "Elicitation",
    "ElicitationResult",
    "SubagentStart",
    "SubagentStop",
    "Stop",
    "StopFailure",
    "Interrupt",
    "SessionEnd",
];

/// Maps one hook to events; empty when the hook carries no activity signal.
/// Hooks fired inside a sub-agent go to its own child session, not to the parent.
pub fn map_hooks(input: &HookInput) -> Vec<MappedEvent> {
    let Some((kind, payload)) = map_hook(input) else {
        return Vec::new();
    };
    let parent_id = &input.session_id;
    let Some(agent_id) = input.agent_id.as_deref().filter(|id| !id.is_empty()) else {
        return vec![MappedEvent { session_id: parent_id.clone(), kind, payload }];
    };
    // Claude Code's internal agents have no type and are not worth a desk.
    let Some(agent_type) = input.agent_type.clone().filter(|name| !name.is_empty()) else {
        return Vec::new();
    };

    let parent = MappedEvent {
        session_id: parent_id.clone(),
        kind,
        payload: payload.clone(),
    };
    let child = |kind, state| MappedEvent {
        session_id: format!("{parent_id}:{agent_id}"),
        kind,
        payload: EventPayload {
            state,
            display_name: Some(agent_type),
            parent_session_id: Some(parent_id.clone()),
            ..payload
        },
    };
    match kind {
        EventKind::SubagentSpawn => {
            let started = child(EventKind::SessionStart, Some(ActivityState::Thinking));
            vec![parent, started]
        }
        EventKind::SubagentEnd => vec![child(EventKind::SessionEnd, None), parent],
        _ => {
            let state = parent.payload.state;
            vec![child(kind, state)]
        }
    }
}

/// Returns the event kind and payload, or `None` when the hook carries no activity signal.
fn map_hook(input: &HookInput) -> Option<(EventKind, EventPayload)> {
    use ActivityState::{Idle, Thinking};

    let (kind, state) = match input.hook_event_name.as_str() {
        // Compaction restarts the session in the middle of a turn.
        "SessionStart" if input.source.as_deref() == Some("compact") => {
            (EventKind::StateChange, Some(Thinking))
        }
        "SessionStart" => (EventKind::SessionStart, Some(Idle)),
        "UserPromptSubmit" | "PermissionDenied" | "ElicitationResult" => {
            (EventKind::StateChange, Some(Thinking))
        }
        "PreToolUse" if input.tool_name.as_deref() == Some("ExitPlanMode") => {
            (EventKind::ApprovalRequested, None)
        }
        "PreToolUse" => (EventKind::ToolStart, None),
        "PermissionRequest" | "Elicitation" => (EventKind::ApprovalRequested, None),
        "PostToolUse" => (EventKind::ToolEnd, None),
        "PostToolUseFailure" if input.is_interrupt => (EventKind::StateChange, Some(Idle)),
        "PostToolUseFailure" | "StopFailure" => (EventKind::Error, None),
        // Sent once all parallel calls are done. A call that the user rejected has no other hook.
        "PostToolBatch" => (EventKind::StateChange, None),
        "SubagentStart" => (EventKind::SubagentSpawn, None),
        // Internal agents have no type and stop without a matching start.
        "SubagentStop" if input.agent_type.as_deref().unwrap_or("").is_empty() => return None,
        "SubagentStop" => (EventKind::SubagentEnd, None),
        "Stop" | "Interrupt" => (EventKind::StateChange, Some(Idle)),
        "SessionEnd" => (EventKind::SessionEnd, None),
        _ => return None,
    };

    let (exit_code, error_message) = match kind {
        EventKind::Error => failure(input),
        _ => (None, None),
    };
    let payload = EventPayload {
        state,
        exit_code,
        error_message,
        tool_name: input.tool_name.clone(),
        tool_call_id: input.tool_use_id.clone(),
        tool_input_key: input_key(input),
        calls_settled: input.hook_event_name == "PostToolBatch",
        target: safe_target(input),
        description: safe_description(input),
        detail: command_detail(input),
        workspace_path: input.cwd.clone(),
        ..Default::default()
    };
    Some((kind, payload))
}

/// Identifies a call by what it does: a permission request has no call ID. Hashed, because the
/// input can hold file contents and secrets.
fn input_key(input: &HookInput) -> Option<String> {
    let source = match (&input.tool_name, &input.mcp_server_name) {
        (Some(tool), _) => serde_json::json!(["tool", tool, input.tool_input]),
        (None, Some(server)) => serde_json::json!(["mcp", server]),
        (None, None) => return None,
    };
    Some(format!("{:x}", Sha256::digest(source.to_string())))
}

/// Exit code and reason of a failure (redacted by `redact_event`, stripped by hub on `--lan`).
fn failure(input: &HookInput) -> (Option<i64>, Option<String>) {
    let error = input.error.as_str().unwrap_or_default();
    if input.hook_event_name == "StopFailure" {
        let parts = [error.replace('_', " "), input.error_details.as_str().unwrap_or("").into()];
        let parts: Vec<String> = parts.into_iter().filter(|part| !part.is_empty()).collect();
        return (None, (!parts.is_empty()).then(|| parts.join(": ")));
    }
    // Failed commands start with a line such as "Exit code 1".
    let (first, rest) = error.split_once('\n').unwrap_or((error, ""));
    let exit_code = first.strip_prefix("Exit code ").and_then(|code| code.trim().parse().ok());
    let message = if exit_code.is_some() { rest } else { error };
    (exit_code, (!message.is_empty()).then(|| message.to_string()))
}

/// Allowlist of displayable tool inputs; anything unknown yields `None`.
fn safe_target(input: &HookInput) -> Option<String> {
    let field = |name: &str| input.tool_input.get(name).and_then(Value::as_str);

    match input.tool_name.as_deref()? {
        "Bash" => summarize_command(field("command")?),
        "Read" | "Edit" | "Write" => Some(relative_path(field("file_path")?, input)),
        "NotebookEdit" => Some(relative_path(field("notebook_path")?, input)),
        "Grep" | "Glob" => Some(relative_path(field("path")?, input)),
        "WebFetch" => url_host(field("url")?),
        "Agent" => field("subagent_type").map(str::to_string),
        _ => None,
    }
}

/// Allowlist of concise human descriptions (redacted before entering state).
fn safe_description(input: &HookInput) -> Option<String> {
    let field = |name: &str| {
        input
            .tool_input
            .get(name)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
    };
    let int_field = |name: &str| input.tool_input.get(name).and_then(Value::as_u64);

    match input.tool_name.as_deref()? {
        "Bash" | "Agent" => field("description").map(str::to_string),
        "Read" => match (int_field("offset"), int_field("limit")) {
            (Some(offset), Some(limit)) if limit > 0 => {
                Some(format!("lines {offset}-{}", offset.saturating_add(limit - 1)))
            }
            (Some(offset), _) => Some(format!("from line {offset}")),
            (None, Some(limit)) if limit > 0 => Some(format!("first {limit} lines")),
            _ => None,
        },
        _ => None,
    }
}

/// Loopback-only command preview (redacted by `redact_event` and stripped by hub on `--lan`).
fn command_detail(input: &HookInput) -> Option<String> {
    if input.tool_name.as_deref()? != "Bash" {
        return None;
    }
    input
        .tool_input
        .get("command")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn relative_path(path: &str, input: &HookInput) -> String {
    input
        .cwd
        .as_deref()
        .and_then(|cwd| Path::new(path).strip_prefix(cwd).ok())
        .filter(|relative| !relative.as_os_str().is_empty())
        .map(|relative| relative.display().to_string())
        .unwrap_or_else(|| path.to_string())
}

/// Host and port only: user info, path and query may hold credentials.
pub fn url_host(url: &str) -> Option<String> {
    let uri: Uri = url.parse().ok()?;
    let host = uri.host()?;
    Some(match uri.port() {
        Some(port) => format!("{host}:{port}"),
        None => host.to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn map(value: Value) -> Option<(EventKind, EventPayload)> {
        map_hook(&serde_json::from_value(value).unwrap())
    }

    fn kind_and_state(value: Value) -> (EventKind, Option<ActivityState>) {
        let (kind, payload) = map(value).unwrap();
        (kind, payload.state)
    }

    fn target(tool: &str, input: Value) -> Option<String> {
        map(json!({
            "hook_event_name": "PreToolUse", "cwd": "/work/app",
            "tool_name": tool, "tool_input": input,
        }))
        .unwrap()
        .1
        .target
    }

    #[test]
    fn maps_lifecycle_events() {
        use ActivityState::{Idle, Thinking};
        use EventKind::*;
        for (event, expected) in [
            ("SessionStart", (SessionStart, Some(Idle))),
            ("UserPromptSubmit", (StateChange, Some(Thinking))),
            ("PreToolUse", (ToolStart, None)),
            ("PermissionRequest", (ApprovalRequested, None)),
            ("PermissionDenied", (StateChange, Some(Thinking))),
            ("PostToolUse", (ToolEnd, None)),
            ("PostToolUseFailure", (Error, None)),
            ("PostToolBatch", (StateChange, None)),
            ("Elicitation", (ApprovalRequested, None)),
            ("ElicitationResult", (StateChange, Some(Thinking))),
            ("Stop", (StateChange, Some(Idle))),
            ("StopFailure", (Error, None)),
            ("Interrupt", (StateChange, Some(Idle))),
            ("SessionEnd", (SessionEnd, None)),
        ] {
            assert_eq!(kind_and_state(json!({"hook_event_name": event})), expected, "{event}");
        }
    }

    #[test]
    fn every_registered_event_is_mapped() {
        for event in HOOK_EVENTS {
            let input = json!({"hook_event_name": event, "agent_type": "Explore"});
            assert!(map(input).is_some(), "{event}");
        }
    }

    #[test]
    fn handles_special_cases() {
        let compact = json!({"hook_event_name": "SessionStart", "source": "compact"});
        assert_eq!(
            kind_and_state(compact),
            (EventKind::StateChange, Some(ActivityState::Thinking))
        );
        let interrupted = json!({"hook_event_name": "PostToolUseFailure", "is_interrupt": true});
        assert_eq!(
            kind_and_state(interrupted),
            (EventKind::StateChange, Some(ActivityState::Idle))
        );
        let plan = json!({"hook_event_name": "PreToolUse", "tool_name": "ExitPlanMode"});
        assert_eq!(kind_and_state(plan).0, EventKind::ApprovalRequested);
        // Internal agents stop without a matching start.
        assert!(map(json!({"hook_event_name": "SubagentStop", "agent_type": ""})).is_none());
        assert!(map(json!({"hook_event_name": "SomethingNew"})).is_none());
    }

    fn mapped(value: Value) -> Vec<MappedEvent> {
        map_hooks(&serde_json::from_value(value).unwrap())
    }

    #[test]
    fn subagent_lifecycle_updates_parent_and_child() {
        let hook = |event: &str| {
            mapped(json!({
                "session_id": "s1", "hook_event_name": event, "cwd": "/work",
                "agent_id": "a1", "agent_type": "Explore",
            }))
        };
        let summary = |events: &[MappedEvent]| -> Vec<(String, EventKind)> {
            events.iter().map(|e| (e.session_id.clone(), e.kind)).collect()
        };

        let start = hook("SubagentStart");
        assert_eq!(
            summary(&start),
            [
                ("s1".into(), EventKind::SubagentSpawn),
                ("s1:a1".into(), EventKind::SessionStart)
            ]
        );
        let child = &start[1].payload;
        assert_eq!(child.parent_session_id.as_deref(), Some("s1"));
        assert_eq!(child.display_name.as_deref(), Some("Explore"));
        assert_eq!(child.state, Some(ActivityState::Thinking));
        assert_eq!(child.workspace_path.as_deref(), Some("/work"));
        assert_eq!(start[0].payload.display_name, None);

        assert_eq!(
            summary(&hook("SubagentStop")),
            [
                ("s1:a1".into(), EventKind::SessionEnd),
                ("s1".into(), EventKind::SubagentEnd)
            ]
        );
    }

    #[test]
    fn subagent_tools_belong_to_the_child_only() {
        let events = mapped(json!({
            "session_id": "s1", "hook_event_name": "PreToolUse", "agent_id": "a1",
            "agent_type": "Explore", "tool_name": "Bash",
            "tool_input": {"command": "cargo test hunter2"},
        }));
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].session_id, "s1:a1");
        assert_eq!(events[0].payload.parent_session_id.as_deref(), Some("s1"));
        assert_eq!(events[0].payload.target.as_deref(), Some("cargo test"));
        assert!(!serde_json::to_string(&events[0].payload.tool_input_key).unwrap().contains("hunter2"));
    }

    #[test]
    fn main_session_started_with_an_agent_type_is_not_a_child() {
        let events = mapped(json!({
            "session_id": "s1", "hook_event_name": "PreToolUse", "agent_type": "reviewer",
        }));
        assert_eq!(events[0].session_id, "s1");
        assert_eq!(events[0].payload.parent_session_id, None);
    }

    #[test]
    fn internal_agents_are_ignored() {
        for event in ["SubagentStart", "PreToolUse", "SubagentStop"] {
            let events = mapped(json!({
                "session_id": "s1", "hook_event_name": event, "agent_id": "a1", "agent_type": "",
            }));
            assert!(events.is_empty(), "{event}");
        }
    }

    #[test]
    fn exposes_only_safe_targets() {
        assert_eq!(
            target("Bash", json!({"command": "git push https://u:hunter2@h"})).as_deref(),
            Some("git push")
        );
        assert_eq!(
            target("Edit", json!({"file_path": "/work/app/src/a.rs", "new_string": "hunter2"}))
                .as_deref(),
            Some("src/a.rs")
        );
        assert_eq!(
            target("Read", json!({"file_path": "/etc/hosts"})).as_deref(),
            Some("/etc/hosts")
        );
        assert_eq!(
            target("WebFetch", json!({"url": "https://u:hunter2@docs.rs:443/x?k=hunter2"}))
                .as_deref(),
            Some("docs.rs:443")
        );
        assert_eq!(
            target("Agent", json!({"subagent_type": "Explore", "prompt": "hunter2"})).as_deref(),
            Some("Explore")
        );
        assert_eq!(target("Grep", json!({"pattern": "hunter2"})), None);
        assert_eq!(target("WebSearch", json!({"query": "hunter2"})), None);
        assert_eq!(target("mcp__x__y", json!({"a": "hunter2"})), None);
    }

    #[test]
    fn populates_safe_descriptions_and_bash_detail() {
        let bash = map(json!({
            "hook_event_name": "PreToolUse",
            "tool_name": "Bash",
            "tool_input": {
                "command": "git -C /repo status && cargo test --offline",
                "description": "Check repo status and run unit tests",
            },
        }))
        .unwrap()
        .1;
        assert_eq!(bash.target.as_deref(), Some("git status && cargo test"));
        assert_eq!(bash.description.as_deref(), Some("Check repo status and run unit tests"));
        assert_eq!(bash.detail.as_deref(), Some("git -C /repo status && cargo test --offline"));

        let read = map(json!({
            "hook_event_name": "PreToolUse",
            "cwd": "/work/app",
            "tool_name": "Read",
            "tool_input": {
                "file_path": "/work/app/src/server.rs",
                "offset": 10,
                "limit": 50,
            },
        }))
        .unwrap()
        .1;
        assert_eq!(read.target.as_deref(), Some("src/server.rs"));
        assert_eq!(read.description.as_deref(), Some("lines 10-59"));
        assert_eq!(read.detail, None);

        let agent = map(json!({
            "hook_event_name": "PreToolUse",
            "tool_name": "Agent",
            "tool_input": {
                "subagent_type": "Explore",
                "description": "Search auth middleware",
                "prompt": "secret prompt",
            },
        }))
        .unwrap()
        .1;
        assert_eq!(agent.target.as_deref(), Some("Explore"));
        assert_eq!(agent.description.as_deref(), Some("Search auth middleware"));
        assert_eq!(agent.detail, None);
    }

    #[test]
    fn failures_carry_the_reason_and_exit_code() {
        let failed = |error: Value| {
            let payload = map(json!({
                "hook_event_name": "PostToolUseFailure", "tool_name": "Bash", "error": error,
            }))
            .unwrap()
            .1;
            (payload.exit_code, payload.error_message)
        };
        assert_eq!(
            failed(json!("Exit code 101\nerror: no such command")),
            (Some(101), Some("error: no such command".into()))
        );
        assert_eq!(failed(json!("Exit code 1")), (Some(1), None));
        assert_eq!(failed(json!("File not found")), (None, Some("File not found".into())));
        // An unexpected type must not drop the whole event.
        assert_eq!(failed(json!({"a": 1})), (None, None));
    }

    #[test]
    fn a_failed_turn_carries_the_api_error() {
        let failed = |extra: Value| {
            let mut value = json!({"hook_event_name": "StopFailure"});
            value.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            map(value).unwrap().1.error_message
        };
        assert_eq!(
            failed(json!({"error": "rate_limit", "error_details": "429 Too Many Requests"})),
            Some("rate limit: 429 Too Many Requests".into())
        );
        assert_eq!(failed(json!({"error": "server_error"})), Some("server error".into()));
        assert_eq!(failed(json!({})), None);
    }

    #[test]
    fn successful_and_interrupted_tools_carry_no_error() {
        for (event, interrupted) in [("PostToolUse", false), ("PostToolUseFailure", true)] {
            let payload = map(json!({
                "hook_event_name": event, "tool_name": "Bash", "error": "hunter2",
                "is_interrupt": interrupted,
            }))
            .unwrap()
            .1;
            assert_eq!(payload.error_message, None, "{event}");
        }
    }
}
