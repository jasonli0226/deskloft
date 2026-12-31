//! Translates Codex rollout lines to canonical events.
//! Messages, reasoning, tool output and patches are never copied, except the message of a failure.

use chrono::{DateTime, Duration, Utc};
use serde::Deserialize;
use serde_json::Value;

use super::call::{exit_code, has_failed, printed_output, Call};
use crate::follow::{TimedEvent, Translate};
use crate::model::{ActivityState, EventKind, EventPayload};

/// Codex does not log prompts. An escalated call without an output after this long is taken
/// for one; quick commands that were approved by a saved rule finish earlier.
const APPROVAL_AFTER: Duration = Duration::seconds(3);
/// Searches have no call ID. Without one, their events would end the wait of another call.
const SEARCH_CALL_ID: &str = "web_search";

#[derive(Deserialize)]
struct Line {
    timestamp: DateTime<Utc>,
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    payload: Value,
}

struct Pending {
    call: Call,
    since: DateTime<Utc>,
    may_prompt: bool,
    waiting: bool,
    /// The hub knows this call, so it must hear about its end too.
    reported: bool,
}

type Event = (EventKind, EventPayload);

pub struct Translator {
    is_subagent: bool,
    turn_active: bool,
    /// Whether escalated calls are put to the user, rather than refused or reviewed by a model.
    asks_user: bool,
    /// Calls without an output yet.
    pending: Vec<Pending>,
}

impl Translator {
    pub fn new(is_subagent: bool) -> Self {
        Self { is_subagent, turn_active: false, asks_user: true, pending: Vec::new() }
    }

    fn response_item(&mut self, item: &Value, at: DateTime<Utc>) -> Vec<Event> {
        match item["type"].as_str() {
            Some("function_call_output" | "custom_tool_call_output") => self.finish_call(item),
            // Logged once the search is done.
            Some("web_search_call") => {
                let tool_call_id = Some(SEARCH_CALL_ID.to_string());
                let ended = EventPayload { tool_call_id, ..Default::default() };
                let tool_name = Some("web_search".to_string());
                let started = EventPayload { tool_name, ..ended.clone() };
                vec![(EventKind::ToolStart, started), (EventKind::ToolEnd, ended)]
            }
            _ => Call::parse(item).map(|call| self.start_call(call, at)).unwrap_or_default(),
        }
    }

    fn start_call(&mut self, call: Call, since: DateTime<Utc>) -> Vec<Event> {
        self.turn_active = true;
        let shown = self.shown_id();
        let may_prompt = call.escalated && self.asks_user;
        let waiting = call.is_question;
        self.pending.push(Pending { call, since, may_prompt, waiting, reported: false });
        self.show_if_changed(shown)
    }

    fn finish_call(&mut self, item: &Value) -> Vec<Event> {
        let id = item["call_id"].as_str();
        let Some(index) = self.pending.iter().position(|p| Some(p.call.id.as_str()) == id) else {
            return Vec::new();
        };
        let shown = self.shown_id();
        let finished = self.pending.remove(index);
        let mut payload = finished.payload();
        payload.exit_code = exit_code(&item["output"]);
        let mut events = Vec::new();
        if has_failed(&item["output"]) {
            payload.error_message = printed_output(&item["output"]);
            events.push((EventKind::Error, payload));
        } else if finished.reported {
            events.push((EventKind::ToolEnd, payload));
        }
        events.extend(self.show_if_changed(shown));
        events
    }

    /// The call shown on the desk: one that waits for the user, or else the oldest.
    fn shown(&self) -> Option<&Pending> {
        self.pending.iter().find(|p| p.waiting).or(self.pending.first())
    }

    fn shown_id(&self) -> Option<String> {
        self.shown().map(|p| p.call.id.clone())
    }

    fn show_if_changed(&mut self, previous: Option<String>) -> Vec<Event> {
        let shown = self.shown_id().filter(|id| Some(id) != previous.as_ref());
        let shown = self.pending.iter_mut().find(|p| Some(&p.call.id) == shown.as_ref());
        shown.map(Pending::report).into_iter().collect()
    }

    fn end_turn(&mut self, error: &Value) -> Vec<Event> {
        let failed = !error.is_null();
        self.turn_active = false;
        self.pending.clear();
        let mut events = Vec::new();
        if failed {
            let message = error["message"].as_str().or(error.as_str()).map(str::to_string);
            let payload = EventPayload { error_message: message, ..Default::default() };
            events.push((EventKind::Error, payload));
        }
        // Sub-agents work on one task, so their desks are cleared after it.
        if self.is_subagent {
            events.push((EventKind::SessionEnd, EventPayload::default()));
        } else if !failed {
            events.push((EventKind::StateChange, state(ActivityState::Idle)));
        }
        events
    }
}

impl Translate for Translator {
    fn translate(&mut self, line: &str) -> Vec<TimedEvent> {
        let Ok(Line { timestamp, kind, payload }) = serde_json::from_str(line) else {
            return Vec::new();
        };
        let events = match (kind.as_str(), payload["type"].as_str()) {
            ("session_meta", _) => vec![(EventKind::SessionStart, state(ActivityState::Idle))],
            ("turn_context", _) => {
                self.asks_user = asks_user(&payload);
                Vec::new()
            }
            ("event_msg", Some("task_started" | "turn_started")) => {
                self.turn_active = true;
                self.pending.clear();
                vec![(EventKind::StateChange, state(ActivityState::Thinking))]
            }
            ("event_msg", Some("task_complete" | "turn_complete")) => {
                self.end_turn(&payload["error"])
            }
            ("event_msg", Some("turn_aborted")) => self.end_turn(&Value::Null),
            ("response_item", _) => self.response_item(&payload, timestamp),
            _ => Vec::new(),
        };
        events.into_iter().map(|(kind, payload)| (timestamp, kind, payload)).collect()
    }

    fn turn_active(&self) -> bool {
        self.turn_active
    }

    fn check_silence(&mut self, now: DateTime<Utc>) -> Option<Event> {
        let blocked = |p: &&mut Pending| p.may_prompt && !p.waiting && now - p.since >= APPROVAL_AFTER;
        let pending = self.pending.iter_mut().find(blocked)?;
        pending.waiting = true;
        Some(pending.report())
    }
}

impl Pending {
    fn payload(&self) -> EventPayload {
        EventPayload {
            tool_call_id: Some(self.call.id.clone()),
            tool_name: Some(self.call.tool.clone()),
            target: self.call.target.clone(),
            description: self.call.description.clone(),
            detail: self.call.detail.clone(),
            ..Default::default()
        }
    }

    fn report(&mut self) -> Event {
        self.reported = true;
        let kind = if self.waiting { EventKind::ApprovalRequested } else { EventKind::ToolStart };
        (kind, self.payload())
    }
}

fn asks_user(context: &Value) -> bool {
    let policy = &context["approval_policy"];
    let refused = policy == "never" || policy["granular"]["sandbox_approval"] == false;
    let reviewed_by_user = matches!(context["approvals_reviewer"].as_str(), None | Some("user"));
    !refused && reviewed_by_user
}

fn state(state: ActivityState) -> EventPayload {
    EventPayload { state: Some(state), ..Default::default() }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{ActivityState, EventKind, EventPayload};
    use chrono::{DateTime, Duration, Utc};
    use serde_json::{json, Value};

    const T0: &str = "2026-01-01T00:00:00.500Z";

    type Row = (EventKind, Option<ActivityState>, Option<String>, Option<String>);

    fn row(kind: EventKind, p: EventPayload) -> Row {
        (kind, p.state, p.tool_name, p.target)
    }

    fn run(t: &mut Translator, kind: &str, payload: Value) -> Vec<Row> {
        let line = json!({"timestamp": T0, "type": kind, "payload": payload}).to_string();
        t.translate(&line).into_iter().map(|(_, kind, p)| row(kind, p)).collect()
    }

    fn event(t: &mut Translator, kind: &str) -> Vec<Row> {
        run(t, "event_msg", json!({"type": kind, "turn_id": "1", "last_agent_message": "hunter2"}))
    }

    fn call(t: &mut Translator, id: &str, arguments: Value) -> Vec<Row> {
        run(t, "response_item", json!({"type": "function_call", "call_id": id,
            "name": "exec_command", "arguments": arguments.to_string()}))
    }

    fn output(t: &mut Translator, id: &str, exit_code: i32) -> Vec<Row> {
        run(t, "response_item", json!({"type": "function_call_output", "call_id": id,
            "output": format!("Process exited with code {exit_code}\nOutput:\nhunter2")}))
    }

    fn silence(t: &mut Translator, seconds: i64) -> Option<Row> {
        let now = T0.parse::<DateTime<Utc>>().unwrap() + Duration::seconds(seconds);
        t.check_silence(now).map(|(kind, p)| row(kind, p))
    }

    fn state(state: ActivityState) -> Row {
        (EventKind::StateChange, Some(state), None, None)
    }

    fn tool(kind: EventKind, target: &str) -> Row {
        (kind, None, Some("exec_command".into()), Some(target.into()))
    }

    fn escalated(command: &str) -> Value {
        json!({"cmd": command, "sandbox_permissions": "require_escalated"})
    }

    fn end(target: &str) -> Row {
        tool(EventKind::ToolEnd, target)
    }

    #[test]
    fn maps_a_turn() {
        let mut t = Translator::new(false);
        assert_eq!(
            run(&mut t, "session_meta", json!({"id": "u1", "base_instructions": {"text": "hunter2"}})),
            [(EventKind::SessionStart, Some(ActivityState::Idle), None, None)]
        );
        assert!(!t.turn_active());
        assert_eq!(event(&mut t, "task_started"), [state(ActivityState::Thinking)]);
        assert!(t.turn_active());
        assert_eq!(
            call(&mut t, "a", json!({"cmd": "cargo test hunter2"})),
            [tool(EventKind::ToolStart, "cargo test")]
        );
        assert_eq!(output(&mut t, "a", 0), [end("cargo test")]);
        assert_eq!(event(&mut t, "task_complete"), [state(ActivityState::Idle)]);
        assert!(!t.turn_active());
    }

    #[test]
    fn failures_and_aborts() {
        let mut t = Translator::new(false);
        call(&mut t, "a", json!({"cmd": "ls"}));
        assert!(t.turn_active(), "the turn may have started before the backfill");
        assert_eq!(output(&mut t, "a", 1), [tool(EventKind::Error, "ls")]);
        assert_eq!(event(&mut t, "turn_aborted"), [state(ActivityState::Idle)]);
        let failed = json!({"type": "task_complete", "error": {"message": "hunter2"}});
        assert_eq!(run(&mut t, "event_msg", failed), [(EventKind::Error, None, None, None)]);
        assert!(!t.turn_active());
    }

    #[test]
    fn shows_the_first_unfinished_call() {
        let mut t = Translator::new(false);
        assert_eq!(call(&mut t, "a", json!({"cmd": "ls"})).len(), 1);
        assert!(call(&mut t, "b", json!({"cmd": "cat"})).is_empty());
        assert!(call(&mut t, "c", json!({"cmd": "wc"})).is_empty());
        assert!(output(&mut t, "b", 0).is_empty());
        assert_eq!(output(&mut t, "a", 0), [end("ls"), tool(EventKind::ToolStart, "wc")]);
        assert_eq!(output(&mut t, "c", 0), [end("wc")]);
        assert!(output(&mut t, "unknown", 0).is_empty());
    }

    #[test]
    fn unanswered_escalation_is_waiting_for_approval() {
        let mut t = Translator::new(false);
        call(&mut t, "a", json!({"cmd": "ls"}));
        call(&mut t, "b", escalated("git push hunter2"));
        assert_eq!(silence(&mut t, 1), None);
        assert_eq!(silence(&mut t, 5), Some(tool(EventKind::ApprovalRequested, "git push")));
        assert_eq!(silence(&mut t, 9), None, "reported once");
        assert_eq!(output(&mut t, "a", 0), [end("ls")]);
        assert_eq!(output(&mut t, "b", 0), [end("git push")]);

        call(&mut t, "c", json!({"cmd": "sleep"}));
        assert_eq!(silence(&mut t, 60), None, "a slow command is not a prompt");
    }

    #[test]
    fn escalation_does_not_wait_when_the_user_is_not_asked() {
        for (context, asks) in [
            (json!({"approval_policy": "on-request"}), true),
            (json!({"approval_policy": "on-request", "approvals_reviewer": "user"}), true),
            (json!({"approval_policy": "on-request", "approvals_reviewer": "auto_review"}), false),
            (json!({"approval_policy": "never"}), false),
            (json!({"approval_policy": {"granular": {"sandbox_approval": true}}}), true),
            (json!({"approval_policy": {"granular": {"sandbox_approval": false}}}), false),
        ] {
            let mut t = Translator::new(false);
            run(&mut t, "turn_context", context.clone());
            call(&mut t, "a", escalated("ls"));
            assert_eq!(silence(&mut t, 5).is_some(), asks, "{context}");
        }
    }

    #[test]
    fn questions_wait_at_once() {
        let mut t = Translator::new(false);
        let question = json!({"type": "function_call", "call_id": "a",
            "name": "request_user_input", "arguments": r#"{"questions":["hunter2"]}"#});
        assert_eq!(
            run(&mut t, "response_item", question),
            [(EventKind::ApprovalRequested, None, Some("request_user_input".into()), None)]
        );
        assert_eq!(silence(&mut t, 9), None);
        let ended = (EventKind::ToolEnd, None, Some("request_user_input".into()), None);
        assert_eq!(output(&mut t, "a", 0), [ended]);
    }

    #[test]
    fn web_searches_are_logged_when_done() {
        let mut t = Translator::new(false);
        let search = json!({"type": "web_search_call", "status": "completed",
                            "action": {"type": "search", "query": "hunter2"}});
        assert_eq!(
            run(&mut t, "response_item", search),
            [(EventKind::ToolStart, None, Some("web_search".into()), None), (EventKind::ToolEnd, None, None, None)]
        );
    }

    #[test]
    fn subagents_end_with_their_turn() {
        let end = (EventKind::SessionEnd, None, None, None);
        let mut t = Translator::new(true);
        event(&mut t, "task_started");
        assert_eq!(event(&mut t, "task_complete"), [end.clone()]);
        assert_eq!(event(&mut t, "turn_aborted"), [end]);
    }

    #[test]
    fn ignores_other_lines() {
        let mut t = Translator::new(false);
        let message = json!({"type": "message", "role": "user", "content": [{"text": "hunter2"}]});
        assert!(run(&mut t, "response_item", message).is_empty());
        assert!(event(&mut t, "agent_message").is_empty());
        assert!(run(&mut t, "compacted", json!({"message": "hunter2"})).is_empty());
        assert!(t.translate("not json").is_empty());
    }

    #[test]
    fn failures_carry_the_reason() {
        let mut t = Translator::new(false);
        let mut reason = |kind: &str, payload: Value| {
            let line = json!({"timestamp": T0, "type": kind, "payload": payload}).to_string();
            t.translate(&line).into_iter().find_map(|(_, _, p)| p.error_message)
        };
        let call = json!({"type": "function_call", "call_id": "a", "name": "exec_command",
            "arguments": r#"{"cmd":"ls"}"#});
        let output = |code: i32| json!({"type": "function_call_output", "call_id": "a",
            "output": format!("Process exited with code {code}\nOutput:\nno such file\n")});
        assert_eq!(reason("response_item", call.clone()), None);
        assert_eq!(reason("response_item", output(1)).as_deref(), Some("no such file\n"));
        assert_eq!(reason("response_item", call), None);
        assert_eq!(reason("response_item", output(0)), None);
        for error in [json!({"message": "limit reached"}), json!("limit reached")] {
            let ended = json!({"type": "task_complete", "error": error});
            assert_eq!(reason("event_msg", ended).as_deref(), Some("limit reached"));
        }
    }
}
