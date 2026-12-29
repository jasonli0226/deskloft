use std::collections::{BTreeMap, HashSet};
use std::sync::Arc;

use chrono::{DateTime, Duration, Utc};
use tokio::sync::{broadcast, RwLock};

use crate::model::{
    ActivityLogItem, ActivityState, AgentEvent, AgentKind, AgentSession, ControlMode, EventKind,
    ServerMessage, SessionMetrics,
};
use crate::redact::redact_event;

const MIN_STATE_DWELL: std::time::Duration = std::time::Duration::from_millis(800);
const IDLE_AFTER_SECS: i64 = 30;
const BUSY_IDLE_AFTER_SECS: i64 = 900;
const OFFLINE_AFTER_SECS: i64 = 600;
/// Measured from the last event, so decayed sessions stay visible as offline for 5 minutes.
const REMOVE_AFTER_SECS: i64 = 900;
/// Sub-agents are short-lived, so their desks are cleared soon after they finish.
const REMOVE_CHILD_AFTER_SECS: i64 = 30;
const MAX_RECENT_ACTIVITY: usize = 30;

/// Maps raw agent tool names into canonical DeskLoft activity states.
pub fn classify_tool(tool_name: &str) -> ActivityState {
    let lower = tool_name.to_ascii_lowercase();

    // "Task" tools contain "ask" but do not ask anything.
    let without_task = lower.replace("task", "");
    if ["ask", "permission", "confirm", "approve"]
        .iter()
        .any(|k| without_task.contains(k))
    {
        return ActivityState::WaitingApproval;
    }
    if ["edit", "write", "patch", "replace", "create_file", "diff"]
        .iter()
        .any(|k| lower.contains(k))
    {
        return ActivityState::Coding;
    }
    if ["bash", "shell", "command", "exec", "terminal", "test", "cargo", "npm"]
        .iter()
        .any(|k| lower.contains(k))
    {
        return ActivityState::Terminal;
    }
    if ["web", "browser", "fetch", "http", "playwright", "search_web"]
        .iter()
        .any(|k| lower.contains(k))
    {
        return ActivityState::Browsing;
    }
    if lower == "ls" {
        return ActivityState::Reading;
    }
    if ["read", "view", "grep", "glob", "find", "list", "search"]
        .iter()
        .any(|k| lower.contains(k))
    {
        return ActivityState::Reading;
    }

    ActivityState::Thinking
}

fn default_display_name(kind: AgentKind) -> &'static str {
    match kind {
        AgentKind::ClaudeCode => "Claude Code",
        AgentKind::Codex => "Codex CLI",
        AgentKind::Antigravity => "Antigravity",
        AgentKind::PiAgent => "Pi Agent",
        AgentKind::Jas => "jas",
        AgentKind::Custom => "Custom Agent",
    }
}

#[derive(Clone)]
pub struct LabStore {
    sessions: Arc<RwLock<BTreeMap<String, AgentSession>>>,
    tx: broadcast::Sender<ServerMessage>,
    demo_mode: bool,
}

impl LabStore {
    pub fn new(demo_mode: bool) -> Self {
        let (tx, _) = broadcast::channel(256);
        Self {
            sessions: Arc::new(RwLock::new(BTreeMap::new())),
            tx,
            demo_mode,
        }
    }

    pub fn demo_mode(&self) -> bool {
        self.demo_mode
    }

    pub fn subscribe(&self) -> broadcast::Receiver<ServerMessage> {
        self.tx.subscribe()
    }

    pub async fn snapshot(&self) -> Vec<AgentSession> {
        let guard = self.sessions.read().await;
        guard.values().cloned().collect()
    }

    pub async fn ingest(&self, raw_event: AgentEvent) -> AgentSession {
        let event = redact_event(&raw_event);
        let updated = {
            let mut guard = self.sessions.write().await;
            let next = reduce_session(guard.get(&event.session_id), &event);
            guard.insert(next.session_id.clone(), next.clone());
            next
        };

        let _ = self.tx.send(ServerMessage::SessionUpsert {
            session: updated.clone(),
        });
        if updated.pending_state.is_some() {
            let store = self.clone();
            let session_id = updated.session_id.clone();
            tokio::spawn(async move {
                tokio::time::sleep(MIN_STATE_DWELL).await;
                store.apply_pending_state(&session_id).await;
            });
        }
        updated
    }

    async fn apply_pending_state(&self, session_id: &str) {
        let updated = {
            let mut guard = self.sessions.write().await;
            let Some(session) = guard.get_mut(session_id) else { return };
            let Some(state) = session.pending_state.take() else { return };
            session.state = state;
            session.clone()
        };
        let _ = self.tx.send(ServerMessage::SessionUpsert { session: updated });
    }

    /// PIDs reported by sessions on `host_id` that are not offline yet.
    pub async fn pids_on_host(&self, host_id: &str) -> Vec<u32> {
        let guard = self.sessions.read().await;
        guard
            .values()
            .filter(|s| s.host_id == host_id && s.state != ActivityState::Offline)
            .filter_map(|s| s.pid)
            .collect()
    }

    /// Transitions inactive sessions from working -> idle -> offline -> removed on a periodic tick.
    pub async fn sweep_stale(&self, now: DateTime<Utc>, local: Option<&LocalProcesses>) {
        let mut changed = Vec::new();
        let mut removed = Vec::new();
        {
            let mut guard = self.sessions.write().await;
            guard.retain(|session_id, session| {
                let elapsed = now.signed_duration_since(session.last_event_at);
                let limit = match session.parent_session_id {
                    Some(_) => REMOVE_CHILD_AFTER_SECS,
                    None => REMOVE_AFTER_SECS,
                };
                let expired = session.state == ActivityState::Offline
                    && elapsed >= Duration::seconds(limit);
                if expired {
                    removed.push(session_id.clone());
                }
                !expired
            });
            let ended: HashSet<String> = guard
                .values()
                .filter(|s| s.state == ActivityState::Offline)
                .map(|s| s.session_id.clone())
                .collect();
            for session in guard.values_mut() {
                let elapsed = now.signed_duration_since(session.last_event_at);
                let parent_ended = session
                    .parent_session_id
                    .as_ref()
                    .is_some_and(|parent| ended.contains(parent));
                let next_state = if parent_ended {
                    ActivityState::Offline
                } else {
                    decayed_state(session, elapsed, local)
                };

                if next_state != session.state {
                    session.state = next_state;
                    session.pending_state = None;
                    if matches!(next_state, ActivityState::Idle | ActivityState::Offline) {
                        session.active_tool = None;
                    }
                    changed.push(session.clone());
                }
            }
        }

        for session_id in removed {
            let _ = self.tx.send(ServerMessage::SessionRemoved { session_id });
        }
        for session in changed {
            let _ = self.tx.send(ServerMessage::SessionUpsert { session });
        }
    }
}

/// Live processes on the hub's own host, used to check sessions that reported a PID.
pub struct LocalProcesses {
    pub host_id: String,
    pub live: HashSet<u32>,
}

impl LocalProcesses {
    /// Returns `None` for sessions without a PID or on another host.
    fn is_alive(&self, session: &AgentSession) -> Option<bool> {
        let pid = session.pid.filter(|_| session.host_id == self.host_id)?;
        Some(self.live.contains(&pid))
    }
}

fn decayed_state(
    session: &AgentSession,
    elapsed: Duration,
    local: Option<&LocalProcesses>,
) -> ActivityState {
    let alive = local.and_then(|processes| processes.is_alive(session));
    if alive == Some(false) {
        return ActivityState::Offline;
    }
    // Sub-agents share the parent's process, so it says nothing about an idle one.
    let kept_alive = alive == Some(true) && session.parent_session_id.is_none();
    match session.state {
        ActivityState::Idle
            if !kept_alive && elapsed >= Duration::seconds(OFFLINE_AFTER_SECS) =>
        {
            ActivityState::Offline
        }
        ActivityState::Offline | ActivityState::Idle | ActivityState::WaitingApproval => {
            session.state
        }
        working => {
            // A running tool or a live process explains the silence, so wait longer.
            let busy = working != ActivityState::Error
                && (session.active_tool.is_some() || alive == Some(true));
            let limit = if busy { BUSY_IDLE_AFTER_SECS } else { IDLE_AFTER_SECS };
            if elapsed >= Duration::seconds(limit) {
                ActivityState::Idle
            } else {
                working
            }
        }
    }
}

fn reduce_session(existing: Option<&AgentSession>, event: &AgentEvent) -> AgentSession {
    let mut session = match existing {
        Some(prev) => prev.clone(),
        None => AgentSession {
            session_id: event.session_id.clone(),
            host_id: event.host_id.clone(),
            agent_kind: event.agent_kind,
            display_name: event
                .payload
                .display_name
                .clone()
                .unwrap_or_else(|| default_display_name(event.agent_kind).to_string()),
            control_mode: event.payload.control_mode.unwrap_or(ControlMode::Readonly),
            parent_session_id: event.payload.parent_session_id.clone(),
            workspace_path: event
                .payload
                .workspace_path
                .clone()
                .unwrap_or_else(|| "~/workspace".to_string()),
            git_branch: event.payload.git_branch.clone(),
            pid: event.payload.pid,
            state: ActivityState::Thinking,
            active_tool: None,
            active_target: None,
            started_at: event.timestamp,
            last_event_at: event.timestamp,
            metrics: SessionMetrics::default(),
            recent_activity: Vec::new(),
            pending_state: None,
        },
    };

    if let Some(name) = &event.payload.display_name {
        session.display_name = name.clone();
    }
    if let Some(mode) = event.payload.control_mode {
        session.control_mode = mode;
    }
    if let Some(workspace) = &event.payload.workspace_path {
        session.workspace_path = workspace.clone();
    }
    if let Some(branch) = &event.payload.git_branch {
        session.git_branch = Some(branch.clone());
    }
    if let Some(pid) = event.payload.pid {
        session.pid = Some(pid);
    }

    let desired_state = match event.kind {
        EventKind::SessionStart => event.payload.state.unwrap_or(ActivityState::Thinking),
        EventKind::StateChange => event.payload.state.unwrap_or(session.state),
        EventKind::ToolStart => {
            session.metrics.tool_calls += 1;
            event
                .payload
                .tool_name
                .as_deref()
                .map(classify_tool)
                .unwrap_or(ActivityState::Thinking)
        }
        EventKind::ToolEnd => ActivityState::Thinking,
        EventKind::SubagentSpawn => {
            session.metrics.active_subagents += 1;
            ActivityState::Thinking
        }
        EventKind::SubagentEnd => {
            session.metrics.active_subagents = session.metrics.active_subagents.saturating_sub(1);
            session.state
        }
        EventKind::ApprovalRequested => ActivityState::WaitingApproval,
        EventKind::Error => {
            session.metrics.errors += 1;
            ActivityState::Error
        }
        EventKind::SessionEnd => ActivityState::Offline,
    };

    let elapsed_ms = event
        .timestamp
        .signed_duration_since(session.last_event_at)
        .num_milliseconds();

    let should_apply_state = existing.is_none()
        || desired_state.bypasses_dwell()
        || session.state.bypasses_dwell()
        || elapsed_ms >= MIN_STATE_DWELL.as_millis() as i64
        || desired_state == session.state;

    if should_apply_state {
        session.state = desired_state;
        session.pending_state = None;
    } else {
        session.pending_state = Some(desired_state);
    }

    match event.kind {
        EventKind::ToolStart | EventKind::ApprovalRequested | EventKind::Error => {
            session.active_tool = event.payload.tool_name.clone();
            session.active_target = event.payload.target.clone();
        }
        EventKind::ToolEnd | EventKind::SessionEnd => {
            session.active_tool = None;
        }
        EventKind::StateChange if session.state == ActivityState::Idle => {
            session.active_tool = None;
        }
        _ => {}
    }

    session.last_event_at = event.timestamp;
    let is_heartbeat = event.kind == EventKind::StateChange && event.payload.state.is_none();
    if is_heartbeat && existing.is_some() {
        return session;
    }
    session.recent_activity.push(ActivityLogItem {
        timestamp: event.timestamp,
        state: desired_state,
        tool_name: event.payload.tool_name.clone(),
        target: event.payload.target.clone(),
    });
    if session.recent_activity.len() > MAX_RECENT_ACTIVITY {
        let excess = session.recent_activity.len() - MAX_RECENT_ACTIVITY;
        session.recent_activity.drain(0..excess);
    }

    session
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::EventPayload;

    fn sample_event(
        session_id: &str,
        kind: EventKind,
        tool: Option<&str>,
        ts: DateTime<Utc>,
    ) -> AgentEvent {
        AgentEvent {
            event_id: "evt-1".into(),
            session_id: session_id.into(),
            host_id: "ubuntu-dev".into(),
            agent_kind: AgentKind::ClaudeCode,
            timestamp: ts,
            kind,
            payload: EventPayload {
                tool_name: tool.map(str::to_string),
                target: Some("src/main.rs".into()),
                workspace_path: Some("~/projects/deskloft".into()),
                ..Default::default()
            },
        }
    }

    #[test]
    fn classifies_common_tools() {
        assert_eq!(classify_tool("edit_file"), ActivityState::Coding);
        assert_eq!(classify_tool("read_file"), ActivityState::Reading);
        assert_eq!(classify_tool("run_command"), ActivityState::Terminal);
        assert_eq!(classify_tool("search_web"), ActivityState::Browsing);
        assert_eq!(classify_tool("ask_question"), ActivityState::WaitingApproval);
    }

    #[tokio::test]
    async fn urgent_approval_bypasses_state_dwell_debounce() {
        let store = LabStore::new(false);
        let t0 = Utc::now();

        let s1 = store
            .ingest(sample_event("s1", EventKind::ToolStart, Some("edit_file"), t0))
            .await;
        assert_eq!(s1.state, ActivityState::Coding);

        // Rapid non-urgent event within 200ms should remain Coding
        let s2 = store
            .ingest(sample_event(
                "s1",
                EventKind::ToolStart,
                Some("read_file"),
                t0 + Duration::milliseconds(200),
            ))
            .await;
        assert_eq!(s2.state, ActivityState::Coding);

        // Urgent approval within 300ms must immediately transition
        let s3 = store
            .ingest(sample_event(
                "s1",
                EventKind::ApprovalRequested,
                Some("bash"),
                t0 + Duration::milliseconds(300),
            ))
            .await;
        assert_eq!(s3.state, ActivityState::WaitingApproval);
    }

    #[tokio::test]
    async fn stale_sweep_transitions_to_idle_then_offline() {
        let store = LabStore::new(false);
        let t0 = Utc::now() - Duration::seconds(45);
        store
            .ingest(sample_event("s1", EventKind::ToolEnd, None, t0))
            .await;

        store.sweep_stale(Utc::now(), None).await;
        let snap = store.snapshot().await;
        assert_eq!(snap[0].state, ActivityState::Idle);

        store
            .sweep_stale(Utc::now() + Duration::seconds(OFFLINE_AFTER_SECS), None)
            .await;
        let snap = store.snapshot().await;
        assert_eq!(snap[0].state, ActivityState::Offline);
    }

    #[tokio::test]
    async fn stale_sweep_removes_long_offline_sessions() {
        let store = LabStore::new(false);
        let t0 = Utc::now();
        store
            .ingest(sample_event("s1", EventKind::SessionEnd, None, t0))
            .await;
        let mut rx = store.subscribe();

        store.sweep_stale(t0 + Duration::seconds(899), None).await;
        assert_eq!(store.snapshot().await.len(), 1);

        store.sweep_stale(t0 + Duration::seconds(900), None).await;
        assert!(store.snapshot().await.is_empty());
        assert!(matches!(
            rx.try_recv(),
            Ok(ServerMessage::SessionRemoved { session_id }) if session_id == "s1"
        ));
    }

    async fn state_after_sweep(
        event: AgentEvent,
        secs: i64,
        local: Option<&LocalProcesses>,
    ) -> ActivityState {
        let store = LabStore::new(false);
        let t0 = event.timestamp;
        store.ingest(event).await;
        store.sweep_stale(t0 + Duration::seconds(secs), local).await;
        store.snapshot().await[0].state
    }

    #[tokio::test]
    async fn running_tool_does_not_decay_to_idle_early() {
        let event = sample_event("s1", EventKind::ToolStart, Some("Bash"), Utc::now());
        assert_eq!(state_after_sweep(event.clone(), 600, None).await, ActivityState::Terminal);
        assert_eq!(state_after_sweep(event, 900, None).await, ActivityState::Idle);
    }

    #[tokio::test]
    async fn dead_process_goes_offline_and_live_process_stays() {
        let mut event = sample_event("s1", EventKind::ApprovalRequested, Some("Bash"), Utc::now());
        event.payload.pid = Some(42);
        let processes = |host: &str, live: &[u32]| LocalProcesses {
            host_id: host.into(),
            live: live.iter().copied().collect(),
        };
        let dead = processes("ubuntu-dev", &[]);
        let live = processes("ubuntu-dev", &[42]);
        let other_host = processes("macbook", &[]);
        assert_eq!(
            state_after_sweep(event.clone(), 1, Some(&other_host)).await,
            ActivityState::WaitingApproval
        );
        assert_eq!(state_after_sweep(event.clone(), 1, Some(&dead)).await, ActivityState::Offline);

        event.kind = EventKind::StateChange;
        event.payload.state = Some(ActivityState::Thinking);
        assert_eq!(state_after_sweep(event.clone(), 60, Some(&live)).await, ActivityState::Thinking);
        assert_eq!(state_after_sweep(event.clone(), 60, None).await, ActivityState::Idle);
        event.payload.state = Some(ActivityState::Idle);
        assert_eq!(state_after_sweep(event.clone(), 9000, Some(&live)).await, ActivityState::Idle);
        assert_eq!(state_after_sweep(event, 9000, None).await, ActivityState::Offline);
    }

    #[tokio::test]
    async fn explicit_idle_applies_immediately_and_clears_tool() {
        let store = LabStore::new(false);
        let t0 = Utc::now();
        store.ingest(sample_event("s1", EventKind::ToolStart, Some("Bash"), t0)).await;
        let mut stop = sample_event("s1", EventKind::StateChange, None, t0 + Duration::milliseconds(50));
        stop.payload.state = Some(ActivityState::Idle);
        let session = store.ingest(stop).await;
        assert_eq!(session.state, ActivityState::Idle);
        assert_eq!(session.active_tool, None);
    }

    #[test]
    fn task_tools_are_not_approvals() {
        assert_eq!(classify_tool("TaskCreate"), ActivityState::Thinking);
        assert_eq!(classify_tool("ls"), ActivityState::Reading);
        assert_eq!(classify_tool("AskUserQuestion"), ActivityState::WaitingApproval);
    }

    #[tokio::test]
    async fn debounced_state_is_applied_after_dwell() {
        let store = LabStore::new(false);
        let t0 = Utc::now();
        store.ingest(sample_event("s1", EventKind::ToolStart, Some("Read"), t0)).await;
        let next = sample_event("s1", EventKind::ToolStart, Some("Bash"), t0 + Duration::milliseconds(100));
        assert_eq!(store.ingest(next).await.state, ActivityState::Reading);

        tokio::time::sleep(MIN_STATE_DWELL + std::time::Duration::from_millis(200)).await;
        assert_eq!(store.snapshot().await[0].state, ActivityState::Terminal);
    }

    fn child_event(kind: EventKind, state: Option<ActivityState>, ts: DateTime<Utc>) -> AgentEvent {
        let mut event = sample_event("s1:a1", kind, None, ts);
        event.payload.parent_session_id = Some("s1".into());
        event.payload.pid = Some(42);
        event.payload.state = state;
        event
    }

    fn alive_42() -> LocalProcesses {
        LocalProcesses {
            host_id: "ubuntu-dev".into(),
            live: HashSet::from([42]),
        }
    }

    #[tokio::test]
    async fn child_goes_offline_with_its_parent_but_survives_parent_idle() {
        let store = LabStore::new(false);
        let t0 = Utc::now();
        let mut idle = sample_event("s1", EventKind::StateChange, None, t0);
        idle.payload.state = Some(ActivityState::Idle);
        store.ingest(idle).await;
        store.ingest(child_event(EventKind::SessionStart, None, t0)).await;
        store.sweep_stale(t0, Some(&alive_42())).await;
        assert_eq!(store.snapshot().await[1].state, ActivityState::Thinking);

        store.ingest(sample_event("s1", EventKind::SessionEnd, None, t0)).await;
        store.sweep_stale(t0, Some(&alive_42())).await;
        assert_eq!(store.snapshot().await[1].state, ActivityState::Offline);
    }

    #[tokio::test]
    async fn idle_child_times_out_even_if_the_shared_process_lives() {
        let event = child_event(EventKind::StateChange, Some(ActivityState::Idle), Utc::now());
        assert_eq!(
            state_after_sweep(event, OFFLINE_AFTER_SECS, Some(&alive_42())).await,
            ActivityState::Offline
        );
    }

    #[tokio::test]
    async fn finished_child_is_removed_quickly() {
        let store = LabStore::new(false);
        let t0 = Utc::now();
        store.ingest(sample_event("s1", EventKind::SessionEnd, None, t0)).await;
        store.ingest(child_event(EventKind::SessionEnd, None, t0)).await;
        store.sweep_stale(t0 + Duration::seconds(29), None).await;
        assert_eq!(store.snapshot().await.len(), 2);
        store.sweep_stale(t0 + Duration::seconds(30), None).await;
        let left = store.snapshot().await;
        assert_eq!(left.len(), 1);
        assert_eq!(left[0].session_id, "s1");
    }

    #[tokio::test]
    async fn heartbeat_extends_activity_without_logging_it() {
        let store = LabStore::new(false);
        let t0 = Utc::now();
        store.ingest(sample_event("s1", EventKind::ToolEnd, None, t0)).await;
        let beat = sample_event("s1", EventKind::StateChange, None, t0 + Duration::seconds(25));
        store.ingest(beat).await;
        store.sweep_stale(t0 + Duration::seconds(40), None).await;
        let session = &store.snapshot().await[0];
        assert_eq!(session.state, ActivityState::Thinking);
        assert_eq!(session.recent_activity.len(), 1);
    }
}
