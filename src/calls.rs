//! Open tool calls of a session. Calls can run in parallel, so the end of one call must not end
//! the wait for the approval of another one.

use crate::model::{ActivityState, AgentEvent, EventKind, PendingApproval};

/// Far above real use; keeps a misbehaving client from growing a session without bound.
const MAX_OPEN_CALLS: usize = 64;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct OpenCalls(Vec<OpenCall>);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpenCall {
    id: Option<String>,
    input_key: Option<String>,
    pub tool: Option<String>,
    pub target: Option<String>,
    /// Set while the call waits for the user.
    pub approval: Option<PendingApproval>,
}

impl OpenCalls {
    /// The call that has waited longest for the user. Agents ask about that one first.
    pub fn waiting(&self) -> Option<&OpenCall> {
        self.0.iter().find(|call| call.approval.is_some())
    }

    pub fn clear(&mut self) {
        self.0.clear();
    }

    /// Updates the calls. `desired` is the state that the event asks for on its own.
    pub fn apply(&mut self, event: &AgentEvent, desired: ActivityState) {
        use ActivityState::{Idle, Offline, WaitingApproval};

        let payload = &event.payload;
        if payload.calls_settled || matches!(desired, Idle | Offline) {
            return self.clear();
        }
        let is_heartbeat = event.kind == EventKind::StateChange && payload.state.is_none();
        let is_subagent = matches!(event.kind, EventKind::SubagentSpawn | EventKind::SubagentEnd);
        if is_heartbeat || is_subagent {
            return;
        }
        if payload.tool_call_id.is_none() && payload.tool_input_key.is_none() {
            // Nothing tells which call this is about, so assume that no older call is open.
            return self.clear();
        }
        match event.kind {
            // Adapters can report a call again once it is the one to show.
            EventKind::ToolStart if self.position_by_id(event).is_some() => {}
            EventKind::ToolStart => self.open(event, desired == WaitingApproval),
            EventKind::ApprovalRequested => self.request(event),
            _ => self.resolve(event),
        }
    }

    fn open(&mut self, event: &AgentEvent, waiting: bool) {
        let payload = &event.payload;
        if self.0.len() >= MAX_OPEN_CALLS {
            self.0.remove(0);
        }
        self.0.push(OpenCall {
            id: payload.tool_call_id.clone(),
            input_key: payload.tool_input_key.clone(),
            tool: payload.tool_name.clone(),
            target: payload.target.clone(),
            approval: waiting.then(|| PendingApproval::from_event(event)),
        });
    }

    fn request(&mut self, event: &AgentEvent) {
        let key = &event.payload.tool_input_key;
        let same_input = |call: &OpenCall| key.is_some() && call.input_key == *key;
        // Two calls can have the same input. Then each request belongs to another one of them.
        let index = self
            .position_by_id(event)
            .or_else(|| self.0.iter().position(|call| same_input(call) && call.approval.is_none()))
            .or_else(|| self.0.iter().position(same_input));
        match index {
            Some(index) => {
                // A repeated request does not restart the wait.
                self.0[index].approval.get_or_insert_with(|| PendingApproval::from_event(event));
            }
            None => self.open(event, true),
        }
    }

    fn resolve(&mut self, event: &AgentEvent) {
        let was_waiting =
            self.position_by_id(event).is_some_and(|index| self.0.remove(index).approval.is_some());
        if was_waiting {
            return;
        }
        // The request came without an ID and matched no start, for example after a lost hook.
        let key = &event.payload.tool_input_key;
        let request = self.0.iter().position(|call| {
            call.id.is_none() && key.is_some() && call.input_key == *key
        });
        if let Some(index) = request {
            self.0.remove(index);
        }
    }

    fn position_by_id(&self, event: &AgentEvent) -> Option<usize> {
        let id = event.payload.tool_call_id.as_ref()?;
        self.0.iter().position(|call| call.id.as_ref() == Some(id))
    }
}

#[cfg(test)]
mod tests {
    use chrono::{DateTime, Duration, Utc};
    use serde_json::{json, Value};

    use crate::claude::map_hooks;
    use crate::model::{ActivityState, AgentEvent, AgentKind, AgentSession, EventKind, EventPayload};
    use crate::state::LabStore;

    /// Replays Claude Code hooks, 10 ms apart, the way `deskloft hook` sends them to the hub.
    struct Replay {
        store: LabStore,
        now: DateTime<Utc>,
    }

    impl Replay {
        fn new() -> Self {
            Self { store: LabStore::with_lan(false, false), now: Utc::now() }
        }

        async fn send(&mut self, kind: EventKind, payload: EventPayload) -> AgentSession {
            self.now += Duration::milliseconds(10);
            let event = AgentEvent {
                event_id: uuid::Uuid::new_v4().to_string(),
                session_id: "s1".into(),
                host_id: "dev".into(),
                agent_kind: AgentKind::ClaudeCode,
                timestamp: self.now,
                kind,
                payload,
            };
            let sent = serde_json::to_string(&event).unwrap();
            self.store.ingest(serde_json::from_str(&sent).unwrap()).await.unwrap()
        }

        async fn hook(&mut self, name: &str, fields: Value) -> AgentSession {
            let mut hook = json!({"session_id": "s1", "hook_event_name": name, "cwd": "/work"});
            hook.as_object_mut().unwrap().extend(fields.as_object().unwrap().clone());
            let mut mapped = map_hooks(&serde_json::from_value(hook).unwrap());
            let event = mapped.remove(0);
            self.send(event.kind, event.payload).await
        }
    }

    fn read(id: &str, path: &str) -> Value {
        json!({"tool_use_id": id, "tool_name": "Read", "tool_input": {"file_path": path}})
    }

    /// Claude Code sends no `tool_use_id` with a permission request.
    fn request(mut call: Value) -> Value {
        call.as_object_mut().unwrap().remove("tool_use_id");
        call
    }

    fn shown(session: &AgentSession) -> (ActivityState, Option<&str>, Option<&str>) {
        (session.state, session.active_tool.as_deref(), session.active_target.as_deref())
    }

    const WAITING: ActivityState = ActivityState::WaitingApproval;

    /// Starts three parallel reads. The first two need approval.
    async fn two_approvals() -> Replay {
        let mut replay = Replay::new();
        replay.hook("PreToolUse", read("t1", "/etc/hostname")).await;
        replay.hook("PreToolUse", read("t2", "/etc/os-release")).await;
        replay.hook("PermissionRequest", request(read("t1", "/etc/hostname"))).await;
        replay.hook("PreToolUse", read("t3", "a.txt")).await;
        replay.hook("PermissionRequest", request(read("t2", "/etc/os-release"))).await;
        replay
    }

    #[tokio::test]
    async fn a_parallel_call_that_starts_or_ends_keeps_the_approval() {
        let mut replay = Replay::new();
        replay.hook("PreToolUse", read("t1", "/etc/hostname")).await;
        replay.hook("PermissionRequest", request(read("t1", "/etc/hostname"))).await;
        let started = replay.hook("PreToolUse", read("t2", "a.txt")).await;
        assert_eq!(shown(&started), (WAITING, Some("Read"), Some("/etc/hostname")));
        let ended = replay.hook("PostToolUse", read("t2", "a.txt")).await;
        assert_eq!(shown(&ended), (WAITING, Some("Read"), Some("/etc/hostname")));
        assert_eq!(ended.recent_activity.last().unwrap().state, ActivityState::Thinking);
        let approved = replay.hook("PostToolUse", read("t1", "/etc/hostname")).await;
        assert_eq!((approved.state, approved.active_tool), (ActivityState::Thinking, None));
    }

    fn push(id: &str, branch: &str) -> Value {
        json!({"tool_use_id": id, "tool_name": "Bash", "tool_input": {
            "command": format!("git push --force origin {branch}"),
            "description": format!("Push {branch}"),
        }})
    }

    fn command(session: &AgentSession) -> Option<&str> {
        session.approval.as_ref()?.detail.as_deref()
    }

    #[tokio::test]
    async fn the_approval_names_the_whole_command_of_the_call_that_waits() {
        let mut replay = Replay::new();
        for (id, branch) in [("t1", "one"), ("t2", "two")] {
            replay.hook("PreToolUse", push(id, branch)).await;
            replay.hook("PermissionRequest", request(push(id, branch))).await;
        }
        let since = replay.now - Duration::milliseconds(20);
        let both = replay.hook("PreToolUse", read("t3", "a.txt")).await;
        // Both have the same short target, so only the approval tells them apart.
        assert_eq!(both.active_target.as_deref(), Some("git push"));
        assert_eq!(command(&both), Some("git push --force origin one"));
        let approval = both.approval.unwrap();
        assert_eq!(approval.description.as_deref(), Some("Push one"));
        assert_eq!(approval.since, since, "other calls do not restart the wait");

        let one_left = replay.hook("PostToolUse", push("t1", "one")).await;
        assert_eq!(command(&one_left), Some("git push --force origin two"));
        // No hook tells that the user rejected the second one.
        let settled = replay.hook("PostToolBatch", json!({})).await;
        assert_eq!((settled.state, settled.approval), (ActivityState::Thinking, None));
        replay.hook("PreToolUse", push("t4", "four")).await;
        let next = replay.hook("PermissionRequest", request(push("t4", "four"))).await;
        assert_eq!(command(&next), Some("git push --force origin four"));
        let stopped = replay.hook("Stop", json!({})).await;
        assert_eq!(stopped.approval, None);
    }

    #[tokio::test]
    async fn approvals_without_call_ids_show_the_latest_request() {
        let mut replay = Replay::new();
        let ask = |detail: &str| EventPayload {
            tool_name: Some("bash".into()),
            detail: Some(detail.into()),
            ..Default::default()
        };
        replay.send(EventKind::ApprovalRequested, ask("rm a")).await;
        let latest = replay.send(EventKind::ApprovalRequested, ask("rm b")).await;
        assert_eq!(command(&latest), Some("rm b"));
        for kind in [EventKind::StateChange, EventKind::SubagentEnd] {
            let waiting = replay.send(kind, EventPayload::default()).await;
            assert_eq!(waiting.approval, latest.approval, "{kind:?}");
        }
        let running = replay.send(EventKind::ToolEnd, EventPayload::default()).await;
        assert_eq!(running.approval, None);
    }

    #[tokio::test]
    async fn the_oldest_open_approval_is_shown_until_all_are_resolved() {
        let mut replay = two_approvals().await;
        let both = replay.hook("PostToolUse", read("t3", "a.txt")).await;
        assert_eq!(shown(&both), (WAITING, Some("Read"), Some("/etc/hostname")));
        let one = replay.hook("PostToolUse", read("t1", "/etc/hostname")).await;
        assert_eq!(shown(&one), (WAITING, Some("Read"), Some("/etc/os-release")));
        let none = replay.hook("PostToolUse", read("t2", "/etc/os-release")).await;
        assert_eq!(none.state, ActivityState::Thinking);
    }

    #[tokio::test]
    async fn a_failed_parallel_call_keeps_the_approval_and_is_counted() {
        let mut replay = two_approvals().await;
        let mut failure = read("t3", "a.txt");
        failure["error"] = json!("File not found");
        let failed = replay.hook("PostToolUseFailure", failure).await;
        assert_eq!(shown(&failed), (WAITING, Some("Read"), Some("/etc/hostname")));
        assert_eq!(failed.metrics.errors, 1);
        assert_eq!(failed.recent_activity.last().unwrap().state, ActivityState::Error);
    }

    /// Claude Code reports nothing for the rejected call itself, only the end of the batch.
    #[tokio::test]
    async fn the_end_of_the_batch_resolves_a_rejected_call() {
        let mut replay = two_approvals().await;
        let waiting = replay.hook("PostToolUse", read("t2", "/etc/os-release")).await;
        assert_eq!(waiting.state, WAITING);
        let entries = waiting.recent_activity.len();
        let settled = replay.hook("PostToolBatch", json!({})).await;
        assert_eq!((settled.state, settled.active_tool), (ActivityState::Thinking, None));
        assert_eq!(settled.recent_activity.len(), entries);
    }

    #[tokio::test]
    async fn the_end_of_a_batch_does_not_drop_a_delayed_state() {
        let mut replay = Replay::new();
        replay.hook("PreToolUse", read("t1", "a.txt")).await;
        let ended = replay.hook("PostToolUse", read("t1", "a.txt")).await;
        assert_eq!(ended.pending_state, Some(ActivityState::Thinking));
        let settled = replay.hook("PostToolBatch", json!({})).await;
        assert_eq!(settled.pending_state, Some(ActivityState::Thinking));
    }

    #[tokio::test]
    async fn the_end_of_a_turn_resolves_every_approval() {
        for (hook, state) in [
            ("Stop", ActivityState::Idle),
            ("Interrupt", ActivityState::Idle),
            ("UserPromptSubmit", ActivityState::Thinking),
            ("StopFailure", ActivityState::Error),
            ("SessionEnd", ActivityState::Offline),
        ] {
            let mut replay = two_approvals().await;
            assert_eq!(replay.hook(hook, json!({})).await.state, state, "{hook}");
            let next = replay.hook("PreToolUse", read("t9", "b.txt")).await;
            assert_ne!(next.state, WAITING, "{hook}");
        }
    }

    #[tokio::test]
    async fn an_interrupted_call_resolves_every_approval() {
        let mut replay = two_approvals().await;
        let mut call = read("t1", "/etc/hostname");
        call["is_interrupt"] = json!(true);
        assert_eq!(replay.hook("PostToolUseFailure", call).await.state, ActivityState::Idle);
    }

    #[tokio::test]
    async fn a_denied_call_resolves_only_its_own_approval() {
        let mut replay = two_approvals().await;
        let one = replay.hook("PermissionDenied", read("t1", "/etc/hostname")).await;
        assert_eq!(shown(&one), (WAITING, Some("Read"), Some("/etc/os-release")));
        let none = replay.hook("PermissionDenied", read("t2", "/etc/os-release")).await;
        assert_eq!((none.state, none.active_tool), (ActivityState::Thinking, None));
    }

    /// The input of an answered question also holds the answers.
    #[tokio::test]
    async fn an_answered_question_is_matched_by_its_id() {
        for tool in ["AskUserQuestion", "ExitPlanMode"] {
            let call = |input: Value| json!({"tool_use_id": "q", "tool_name": tool, "tool_input": input});
            let mut replay = Replay::new();
            let asked = replay.hook("PreToolUse", call(json!({"q": 1}))).await;
            assert_eq!(asked.state, WAITING, "{tool}");
            replay.hook("PreToolUse", read("t1", "a.txt")).await;
            replay.hook("PermissionRequest", request(call(json!({"q": 1})))).await;
            assert_eq!(replay.hook("PostToolUse", read("t1", "a.txt")).await.state, WAITING);
            let answered = replay.hook("PostToolUse", call(json!({"q": 1, "answers": 2}))).await;
            assert_eq!(answered.state, ActivityState::Thinking, "{tool}");
        }
    }

    #[tokio::test]
    async fn a_request_without_a_known_start_is_matched_by_its_input() {
        let mut replay = Replay::new();
        replay.hook("PermissionRequest", request(read("t1", "/etc/hostname"))).await;
        assert_eq!(replay.hook("PostToolUse", read("t2", "a.txt")).await.state, WAITING);
        let approved = replay.hook("PostToolUse", read("t1", "/etc/hostname")).await;
        assert_eq!(approved.state, ActivityState::Thinking);
    }

    #[tokio::test]
    async fn sub_agents_of_a_session_keep_its_approval() {
        let mut replay = two_approvals().await;
        let agent = json!({"agent_id": "a1", "agent_type": "Explore"});
        let started = replay.hook("SubagentStart", agent).await;
        assert_eq!(shown(&started), (WAITING, Some("Read"), Some("/etc/hostname")));
        let ended = replay.send(EventKind::SubagentEnd, EventPayload::default()).await;
        assert_eq!(ended.state, WAITING);
    }

    #[tokio::test]
    async fn an_answered_mcp_question_resolves_only_itself() {
        let server = json!({"mcp_server_name": "docs"});
        let mut replay = Replay::new();
        assert_eq!(replay.hook("Elicitation", server.clone()).await.state, WAITING);
        assert_eq!(replay.hook("PostToolUse", read("t1", "a.txt")).await.state, WAITING);
        let answered = replay.hook("ElicitationResult", server).await;
        assert_eq!(answered.state, ActivityState::Thinking);
    }

    /// Agents that send no call IDs keep the simple rule: the next event ends the wait.
    #[tokio::test]
    async fn without_call_ids_the_next_tool_event_ends_the_wait() {
        for kind in [EventKind::ToolStart, EventKind::ToolEnd] {
            let mut replay = Replay::new();
            let bash = || EventPayload { tool_name: Some("Bash".into()), ..Default::default() };
            assert_eq!(replay.send(EventKind::ApprovalRequested, bash()).await.state, WAITING);
            assert_ne!(replay.send(kind, bash()).await.state, WAITING);
        }
    }

    #[tokio::test]
    async fn an_error_shows_the_call_that_failed() {
        let mut replay = Replay::new();
        replay.hook("PreToolUse", read("t1", "a.txt")).await;
        let failed = replay
            .hook("PostToolUseFailure", json!({
                "tool_use_id": "t2", "tool_name": "Bash",
                "tool_input": {"command": "go test"}, "error": "Exit code 1\nFAIL",
            }))
            .await;
        assert_eq!(shown(&failed), (ActivityState::Error, Some("Bash"), Some("go test")));
        // A failed turn belongs to no tool.
        let turn = replay.hook("StopFailure", json!({"error": "rate_limit"})).await;
        assert_eq!(shown(&turn), (ActivityState::Error, None, None));
    }
}
