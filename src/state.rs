use std::collections::BTreeMap;
use std::sync::Arc;

use chrono::{DateTime, Duration, Utc};
use tokio::sync::{broadcast, RwLock};

use crate::model::{
    ActivityLogItem, ActivityState, AgentEvent, AgentKind, AgentSession, ControlMode, EventKind,
    ServerMessage, SessionMetrics,
};
use crate::redact::redact_event;

const MIN_STATE_DWELL_MS: i64 = 800;
const IDLE_AFTER_SECS: i64 = 30;
const OFFLINE_AFTER_SECS: i64 = 600;
/// Measured from the last event, so decayed sessions stay visible as offline for 5 minutes.
const REMOVE_AFTER_SECS: i64 = 900;
const MAX_RECENT_ACTIVITY: usize = 30;

/// Maps raw agent tool names into canonical DeskLoft activity states.
pub fn classify_tool(tool_name: &str) -> ActivityState {
    let lower = tool_name.to_ascii_lowercase();

    if ["ask", "permission", "confirm", "approve"]
        .iter()
        .any(|k| lower.contains(k))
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
        updated
    }

    /// Transitions inactive sessions from working -> idle -> offline -> removed on a periodic tick.
    pub async fn sweep_stale(&self, now: DateTime<Utc>) {
        let mut changed = Vec::new();
        let mut removed = Vec::new();
        {
            let mut guard = self.sessions.write().await;
            guard.retain(|session_id, session| {
                let elapsed = now.signed_duration_since(session.last_event_at);
                let expired = session.state == ActivityState::Offline
                    && elapsed >= Duration::seconds(REMOVE_AFTER_SECS);
                if expired {
                    removed.push(session_id.clone());
                }
                !expired
            });
            for session in guard.values_mut() {
                let elapsed = now.signed_duration_since(session.last_event_at);
                let next_state = match session.state {
                    ActivityState::Offline => ActivityState::Offline,
                    ActivityState::Idle if elapsed >= Duration::seconds(OFFLINE_AFTER_SECS) => {
                        ActivityState::Offline
                    }
                    ActivityState::Idle => ActivityState::Idle,
                    ActivityState::WaitingApproval => ActivityState::WaitingApproval,
                    _ if elapsed >= Duration::seconds(IDLE_AFTER_SECS) => ActivityState::Idle,
                    other => other,
                };

                if next_state != session.state {
                    session.state = next_state;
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
        || desired_state.is_urgent()
        || session.state.is_urgent()
        || elapsed_ms >= MIN_STATE_DWELL_MS
        || desired_state == session.state;

    if should_apply_state {
        session.state = desired_state;
    }

    match event.kind {
        EventKind::ToolStart | EventKind::ApprovalRequested | EventKind::Error => {
            session.active_tool = event.payload.tool_name.clone();
            session.active_target = event.payload.target.clone();
        }
        EventKind::ToolEnd | EventKind::SessionEnd => {
            session.active_tool = None;
        }
        _ => {}
    }

    session.last_event_at = event.timestamp;
    session.recent_activity.push(ActivityLogItem {
        timestamp: event.timestamp,
        state: session.state,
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
            .ingest(sample_event("s1", EventKind::ToolStart, Some("edit_file"), t0))
            .await;

        store.sweep_stale(Utc::now()).await;
        let snap = store.snapshot().await;
        assert_eq!(snap[0].state, ActivityState::Idle);

        store
            .sweep_stale(Utc::now() + Duration::seconds(OFFLINE_AFTER_SECS))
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

        store.sweep_stale(t0 + Duration::seconds(899)).await;
        assert_eq!(store.snapshot().await.len(), 1);

        store.sweep_stale(t0 + Duration::seconds(900)).await;
        assert!(store.snapshot().await.is_empty());
        assert!(matches!(
            rx.try_recv(),
            Ok(ServerMessage::SessionRemoved { session_id }) if session_id == "s1"
        ));
    }
}
