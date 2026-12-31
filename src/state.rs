use std::collections::{BTreeMap, HashSet, VecDeque};
use std::sync::Arc;

use chrono::{DateTime, Duration, Utc};
use tokio::sync::{broadcast, Mutex, RwLock};

use crate::calls::OpenCalls;
use crate::classify::classify_tool;
use crate::desk::{allowed_state, enforce_status, Launch, PendingLaunches, StoppedSessions};
use crate::model::{
    ActivityLogItem, ActivityState, AgentEvent, AgentKind, AgentSession, ControlMode, EventKind,
    PendingApproval, ServerMessage, SessionMetrics,
};
use crate::redact::redact_event;
use crate::sources::Sources;
use crate::unconfirmed::mark_approvals;

const MIN_STATE_DWELL: std::time::Duration = std::time::Duration::from_millis(800);
const IDLE_AFTER_SECS: i64 = 30;
const BUSY_IDLE_AFTER_SECS: i64 = 900;
const OFFLINE_AFTER_SECS: i64 = 600;
/// Measured from the last event, so decayed sessions stay visible as offline for 5 minutes.
const REMOVE_AFTER_SECS: i64 = 900;
/// Sub-agents are short-lived, so their desks are cleared soon after they finish.
const REMOVE_CHILD_AFTER_SECS: i64 = 30;
const MAX_RECENT_ACTIVITY: usize = 150;
/// Far above real use; keeps a misbehaving client from growing the hub without bound.
pub(crate) const MAX_SESSIONS: usize = 500;
const MAX_SEEN_EVENT_IDS: usize = 64;

pub(crate) fn default_display_name(kind: AgentKind) -> &'static str {
    match kind {
        AgentKind::ClaudeCode => "Claude Code",
        AgentKind::Codex => "Codex CLI",
        AgentKind::Antigravity => "Antigravity",
        AgentKind::PiAgent => "Pi Agent",
        AgentKind::Jas => "jas",
        AgentKind::Custom => "Custom Agent",
    }
}

/// The result of `LabStore::remove_session`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Dismissal {
    Removed,
    NotFound,
    /// The desk belongs to a launched agent and stays until its terminal is removed.
    HasTerminal,
}

#[derive(Clone)]
pub struct LabStore {
    pub(crate) sessions: Arc<RwLock<BTreeMap<String, AgentSession>>>,
    /// Held by `sync_desks` while it takes and applies a list of terminals.
    pub(crate) desk_order: Arc<Mutex<()>>,
    /// The terminals that `sync_terminals` applied last. Locked only while `sessions` is.
    pub(crate) launches: Arc<std::sync::Mutex<Vec<Launch>>>,
    /// Locked only while `sessions` is.
    pub(crate) stopped: Arc<std::sync::Mutex<StoppedSessions>>,
    /// Launches that `launches` does not have yet. No other lock is taken while this one is held.
    pub(crate) pending: PendingLaunches,
    pub(crate) sources: Sources,
    pub(crate) tx: broadcast::Sender<ServerMessage>,
    demo_mode: bool,
    lan_mode: bool,
}

impl LabStore {
    pub fn new(demo_mode: bool) -> Self {
        Self::with_lan(demo_mode, false)
    }

    pub fn with_lan(demo_mode: bool, lan_mode: bool) -> Self {
        let (tx, _) = broadcast::channel(256);
        Self {
            sessions: Arc::new(RwLock::new(BTreeMap::new())),
            desk_order: Arc::default(),
            launches: Arc::default(),
            stopped: Arc::default(),
            pending: PendingLaunches::default(),
            sources: Sources::default(),
            tx,
            demo_mode,
            lan_mode,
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

    /// Applies an event, broadcasts the result and returns the session. A redelivered event
    /// changes nothing. `None` if there is no session, because a stopped agent left the event.
    pub async fn ingest(&self, raw_event: AgentEvent) -> Option<AgentSession> {
        let event = self.redacted(&raw_event);
        let mut sessions = self.sessions.write().await;
        let evicted = self.apply_all(&mut sessions, std::slice::from_ref(&event));
        let session = sessions.get(&event.session_id).cloned();
        drop(sessions);
        warn_about_limit(evicted);
        session
    }

    /// Applies events that were found together. Sessions are linked to launched agents only
    /// after all of them, so the first one does not get a terminal that fits another one too.
    pub async fn ingest_all(&self, raw_events: Vec<AgentEvent>) {
        if raw_events.is_empty() {
            return;
        }
        let events: Vec<_> = raw_events.iter().map(|event| self.redacted(event)).collect();
        let mut sessions = self.sessions.write().await;
        let evicted = self.apply_all(&mut sessions, &events);
        drop(sessions);
        warn_about_limit(evicted);
    }

    pub(crate) fn redacted(&self, raw_event: &AgentEvent) -> AgentEvent {
        let mut event = redact_event(raw_event);
        if self.lan_mode {
            // Command previews and error messages stay on loopback only, so raw arguments and
            // command output never cross the LAN.
            event.payload.detail = None;
            event.payload.error_message = None;
        }
        event
    }

    /// Broadcasts happen under the lock, here and below. Otherwise an update could arrive after
    /// the removal or the end of a launched desk, and no later message would correct it.
    /// Returns how many sessions were removed because of the limit. The caller logs this after
    /// it releases the lock, because writing a log can block.
    pub(crate) fn apply_all(
        &self,
        sessions: &mut BTreeMap<String, AgentSession>,
        events: &[AgentEvent],
    ) -> usize {
        let mut applied = Vec::with_capacity(events.len());
        let mut evicted = 0;
        for event in events {
            if self.lacks_proof(sessions, event) || self.is_leftover(sessions, event) {
                continue;
            }
            let is_new = !sessions.contains_key(&event.session_id);
            if is_new && self.make_room(sessions) {
                evicted += 1;
            }
            if self.apply(sessions, event) {
                applied.push((event, is_new));
            }
        }
        self.link_and_broadcast(sessions, &applied);
        evicted
    }

    /// Removes a session if the store is full. Returns whether it did.
    fn make_room(&self, sessions: &mut BTreeMap<String, AgentSession>) -> bool {
        if sessions.len() < MAX_SESSIONS {
            return false;
        }
        let Some(session_id) = eviction_candidate(sessions) else { return false };
        sessions.remove(&session_id);
        let _ = self.tx.send(ServerMessage::SessionRemoved { session_id });
        true
    }

    /// Returns false for a redelivered event. The caller broadcasts the new state.
    fn apply(&self, sessions: &mut BTreeMap<String, AgentSession>, event: &AgentEvent) -> bool {
        let known = sessions.get(&event.session_id);
        if known.is_some_and(|s| s.seen_event_ids.contains(&event.event_id)) {
            return false;
        }
        self.release_terminal(sessions, event);
        let existing = sessions.get(&event.session_id);
        let previous_window = existing.map_or(0, |s| s.dwell_window);
        let mut next = reduce_session(existing, event);
        enforce_status(&mut next);
        let window = next.dwell_window;
        sessions.insert(next.session_id.clone(), next);
        if window != previous_window {
            let store = self.clone();
            let session_id = event.session_id.clone();
            tokio::spawn(async move {
                tokio::time::sleep(MIN_STATE_DWELL).await;
                store.apply_pending_state(&session_id, window).await;
            });
        }
        true
    }

    /// Ends a dwell window, unless it was already closed and another one opened since.
    async fn apply_pending_state(&self, session_id: &str, window: u64) {
        let mut guard = self.sessions.write().await;
        let Some(session) = guard.get_mut(session_id) else { return };
        if session.dwell_window != window {
            return;
        }
        let Some(state) = session.pending_state.take() else { return };
        session.state = state;
        enforce_status(session);
        let _ = self.tx.send(ServerMessage::SessionUpsert { session: session.clone() });
    }

    /// Removes a session immediately (manual dismiss) and broadcasts `session_removed`.
    pub async fn remove_session(&self, session_id: &str) -> Dismissal {
        let mut guard = self.sessions.write().await;
        match guard.get(session_id) {
            None => return Dismissal::NotFound,
            Some(session) if session.terminal_id.is_some() => return Dismissal::HasTerminal,
            Some(_) => guard.remove(session_id),
        };
        let _ = self.tx.send(ServerMessage::SessionRemoved {
            session_id: session_id.to_string(),
        });
        Dismissal::Removed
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
                let elapsed = now.signed_duration_since(session.heard_at);
                let limit = match session.parent_session_id {
                    Some(_) => REMOVE_CHILD_AFTER_SECS,
                    None => REMOVE_AFTER_SECS,
                };
                let expired = session.terminal_id.is_none()
                    && session.state == ActivityState::Offline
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
                let elapsed = now.signed_duration_since(session.heard_at);
                let parent_ended = session
                    .parent_session_id
                    .as_ref()
                    .is_some_and(|parent| ended.contains(parent));
                let next_state = if parent_ended {
                    ActivityState::Offline
                } else {
                    decayed_state(session, elapsed, local)
                };
                let next_state = allowed_state(session.terminal_status, next_state);

                if next_state != session.state {
                    session.state = next_state;
                    session.pending_state = None;
                    if matches!(next_state, ActivityState::Idle | ActivityState::Offline) {
                        session.active_tool = None;
                        session.open_calls.clear();
                        session.approval = None;
                    }
                    changed.push(session.clone());
                }
            }
            changed.extend(mark_approvals(&mut guard, now, local));
            for session_id in removed {
                let _ = self.tx.send(ServerMessage::SessionRemoved { session_id });
            }
            for session in changed {
                let _ = self.tx.send(ServerMessage::SessionUpsert { session });
            }
        }
    }
}

fn warn_about_limit(evicted: usize) {
    if evicted > 0 {
        tracing::warn!(limit = MAX_SESSIONS, evicted, "session limit reached; removed the oldest");
    }
}

/// Picks the session to drop when the store is full: offline ones first, then the oldest.
/// `None` if only launched desks are left. Their number is limited, so the store may grow.
fn eviction_candidate(sessions: &BTreeMap<String, AgentSession>) -> Option<String> {
    sessions
        .values()
        .filter(|s| s.terminal_id.is_none())
        .min_by_key(|s| (s.state != ActivityState::Offline, s.heard_at))
        .map(|s| s.session_id.clone())
}

/// Live processes on the hub's own host, used to check sessions that reported a PID.
pub struct LocalProcesses {
    pub host_id: String,
    pub live: HashSet<u32>,
}

impl LocalProcesses {
    /// Returns `None` for sessions without a PID or on another host.
    pub(crate) fn is_alive(&self, session: &AgentSession) -> Option<bool> {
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

/// Events without an ID cannot be told apart, so they are never remembered.
fn remember_event(seen: &mut VecDeque<String>, event_id: &str) {
    if event_id.is_empty() {
        return;
    }
    if seen.len() >= MAX_SEEN_EVENT_IDS {
        seen.pop_front();
    }
    seen.push_back(event_id.to_string());
}

fn reduce_session(existing: Option<&AgentSession>, event: &AgentEvent) -> AgentSession {
    let heard_at = event.heard_at();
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
            task_name: None,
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
            terminal_id: None,
            terminal_status: None,
            approval: None,
            heard_at,
            pending_state: None,
            dwell_window: 0,
            seen_event_ids: VecDeque::new(),
            open_calls: OpenCalls::default(),
            active_tool_started_at: None,
            session_started_at: None,
            session_folder: None,
            replaced_in: None,
        },
    };

    remember_event(&mut session.seen_event_ids, &event.event_id);
    if let Some(name) = &event.payload.display_name {
        session.display_name = name.clone();
    }
    if let Some(mode) = event.payload.control_mode {
        session.control_mode = mode;
    }
    if let Some(workspace) = &event.payload.workspace_path {
        session.workspace_path = workspace.clone();
    }
    if let Some(folder) = &event.payload.session_folder {
        session.session_folder = Some(folder.clone());
    }
    // Antigravity may name the parent only after the first events. A parent is on the same host.
    if session.parent_session_id.is_none() && session.host_id == event.host_id {
        session.parent_session_id = event.payload.parent_session_id.clone();
    }
    if let Some(branch) = &event.payload.git_branch {
        session.git_branch = Some(branch.clone());
    }
    // A session that has ended is not what a running agent works on.
    session.session_started_at =
        event.payload.session_started_at.filter(|_| event.kind != EventKind::SessionEnd);
    // The PID of a launched desk comes from its terminal.
    if let Some(pid) = event.payload.pid.filter(|_| session.terminal_id.is_none()) {
        session.pid = Some(pid);
    }

    let event_state = match event.kind {
        EventKind::SessionStart => event.payload.state.unwrap_or(ActivityState::Thinking),
        // The end of a batch follows its last call at once, so a delayed state must survive it.
        EventKind::StateChange if event.payload.calls_settled => {
            event.payload.state.or(session.pending_state).unwrap_or(session.state)
        }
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

    let was_waiting = session.open_calls.waiting().is_some();
    session.open_calls.apply(event, event_state);
    let waiting = session.open_calls.waiting().cloned();
    let desired_state = match event_state {
        _ if waiting.is_some() => ActivityState::WaitingApproval,
        // Only the end of the batch tells that the user rejected the last call.
        ActivityState::WaitingApproval if event.payload.calls_settled => ActivityState::Thinking,
        state => state,
    };

    let elapsed_ms = heard_at.signed_duration_since(session.heard_at).num_milliseconds();

    let should_apply_state = existing.is_none()
        || desired_state.bypasses_dwell()
        || session.state.bypasses_dwell()
        || elapsed_ms >= MIN_STATE_DWELL.as_millis() as i64
        || desired_state == session.state;

    if should_apply_state {
        session.state = desired_state;
        session.pending_state = None;
    } else {
        // A later event inside the window replaces the state but keeps the running timer;
        // restarting it would let a steady stream of events postpone the change forever.
        if session.pending_state.is_none() {
            session.dwell_window += 1;
        }
        session.pending_state = Some(desired_state);
    }

    let mut computed_duration_ms = event.payload.duration_ms;
    let mut completed_tool_started_at = None;

    match event.kind {
        EventKind::ToolStart => {
            session.active_tool = event.payload.tool_name.clone();
            session.active_target = event.payload.target.clone();
            session.active_tool_started_at = Some(event.timestamp);
        }
        EventKind::ApprovalRequested => {
            session.active_tool = event.payload.tool_name.clone();
            session.active_target = event.payload.target.clone();
        }
        EventKind::Error => {
            let matches_active_tool = match (&event.payload.tool_name, &session.active_tool) {
                (Some(event_tool), Some(active_tool)) => event_tool == active_tool,
                (Some(_), None) => true,
                (None, _) => false,
            };
            if matches_active_tool {
                session.active_tool = event.payload.tool_name.clone();
                session.active_target = event.payload.target.clone();
                completed_tool_started_at = session.active_tool_started_at.take();
                if computed_duration_ms.is_none() {
                    computed_duration_ms = completed_tool_started_at.and_then(|start| {
                        u64::try_from(
                            event.timestamp.signed_duration_since(start).num_milliseconds(),
                        )
                        .ok()
                    });
                }
            } else {
                // The reason comes from this event, so the tool must too.
                session.active_tool = event.payload.tool_name.clone();
                session.active_target = event.payload.target.clone();
            }
        }
        EventKind::ToolEnd => {
            session.active_tool = None;
            completed_tool_started_at = session.active_tool_started_at.take();
            if computed_duration_ms.is_none() {
                computed_duration_ms = completed_tool_started_at.and_then(|start| {
                    u64::try_from(event.timestamp.signed_duration_since(start).num_milliseconds())
                        .ok()
                });
            }
        }
        EventKind::SessionEnd => {
            session.active_tool = None;
            session.active_tool_started_at = None;
        }
        EventKind::StateChange if session.state == ActivityState::Idle => {
            session.active_tool = None;
            session.active_tool_started_at = None;
        }
        EventKind::StateChange if was_waiting => session.active_tool = None,
        _ => {}
    }
    if let Some(call) = waiting {
        session.active_tool = call.tool;
        session.active_target = call.target;
        session.approval = call.approval;
    } else if session.state != ActivityState::WaitingApproval {
        session.approval = None;
    } else if session.approval.is_none()
        || matches!(event.kind, EventKind::ApprovalRequested | EventKind::ToolStart)
    {
        // The agent does not identify its calls, so the latest request counts.
        session.approval = Some(PendingApproval::from_event(event));
    }
    if let Some(approval) = &mut session.approval {
        approval.unconfirmed = false;
    }

    if let Some(started_at) = completed_tool_started_at {
        if computed_duration_ms.is_some() || event.payload.exit_code.is_some() {
            if let Some(entry) = session.recent_activity.iter_mut().rev().find(|item| {
                item.timestamp == started_at
                    && item.duration_ms.is_none()
                    && event
                        .payload
                        .tool_name
                        .as_ref()
                        .is_none_or(|tool| item.tool_name.as_ref() == Some(tool))
                    && event
                        .payload
                        .target
                        .as_ref()
                        .is_none_or(|target| item.target.as_ref() == Some(target))
            }) {
                entry.duration_ms = computed_duration_ms;
                if entry.exit_code.is_none() {
                    entry.exit_code = event.payload.exit_code;
                }
            }
        }
    }

    session.last_event_at = event.timestamp;
    session.heard_at = heard_at;
    let is_heartbeat = event.kind == EventKind::StateChange && event.payload.state.is_none();
    if is_heartbeat && existing.is_some() {
        return session;
    }
    session.recent_activity.push(ActivityLogItem {
        timestamp: event.timestamp,
        state: event_state,
        tool_name: event.payload.tool_name.clone(),
        target: event.payload.target.clone(),
        description: event.payload.description.clone(),
        detail: event.payload.detail.clone(),
        duration_ms: computed_duration_ms,
        exit_code: event.payload.exit_code,
        error_message: event.payload.error_message.clone(),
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
            event_id: uuid::Uuid::new_v4().to_string(),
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

    #[tokio::test]
    async fn urgent_approval_bypasses_state_dwell_debounce() {
        let store = LabStore::new(false);
        let t0 = Utc::now();

        let s1 = store
            .ingest(sample_event("s1", EventKind::ToolStart, Some("edit_file"), t0))
            .await
            .unwrap();
        assert_eq!(s1.state, ActivityState::Coding);

        // Rapid non-urgent event within 200ms should remain Coding
        let s2 = store
            .ingest(sample_event(
                "s1",
                EventKind::ToolStart,
                Some("read_file"),
                t0 + Duration::milliseconds(200),
            ))
            .await
            .unwrap();
        assert_eq!(s2.state, ActivityState::Coding);

        // Urgent approval within 300ms must immediately transition
        let s3 = store
            .ingest(sample_event(
                "s1",
                EventKind::ApprovalRequested,
                Some("bash"),
                t0 + Duration::milliseconds(300),
            ))
            .await
            .unwrap();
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

    /// An event over HTTP from a machine whose clock is wrong by `offset`.
    fn client_event(kind: EventKind, tool: Option<&str>, offset: Duration) -> AgentEvent {
        let mut event = sample_event("s1", kind, tool, Utc::now() + offset);
        event.payload.from_client = true;
        event
    }

    const WRONG_CLOCKS: [Duration; 2] = [Duration::days(-2000), Duration::days(2000)];

    #[tokio::test]
    async fn expiry_does_not_trust_the_clock_of_a_client() {
        for offset in WRONG_CLOCKS {
            let store = LabStore::new(false);
            let event = client_event(EventKind::ToolEnd, None, offset);
            let session = store.ingest(event.clone()).await.unwrap();
            assert_eq!(session.last_event_at, event.timestamp, "shown as the client sent it");

            let now = Utc::now();
            for (seconds, expected) in [
                (0, ActivityState::Thinking),
                (IDLE_AFTER_SECS + 1, ActivityState::Idle),
                (OFFLINE_AFTER_SECS + 1, ActivityState::Offline),
            ] {
                store.sweep_stale(now + Duration::seconds(seconds), None).await;
                assert_eq!(store.snapshot().await[0].state, expected, "{offset} {seconds}");
            }
            store.sweep_stale(now + Duration::seconds(REMOVE_AFTER_SECS + 1), None).await;
            assert!(store.snapshot().await.is_empty(), "{offset}");
        }
    }

    #[tokio::test]
    async fn the_dwell_window_does_not_trust_the_clock_of_a_client() {
        for offset in WRONG_CLOCKS {
            let store = LabStore::new(false);
            store.ingest(client_event(EventKind::ToolStart, Some("Edit"), Duration::zero())).await;
            let rapid = client_event(EventKind::ToolStart, Some("Read"), offset);
            assert_eq!(store.ingest(rapid).await.unwrap().state, ActivityState::Coding, "{offset}");
        }
    }

    #[tokio::test]
    async fn a_full_store_drops_the_session_that_was_silent_longest() {
        let store = LabStore::new(false);
        for i in 0..MAX_SESSIONS {
            // The first one claims to be the newest, and the others claim to be old.
            let offset = if i == 0 { Duration::days(2000) } else { Duration::days(-2000) };
            let mut event = client_event(EventKind::ToolStart, None, offset);
            event.session_id = format!("s{i}");
            store.ingest(event).await;
        }
        let mut event = client_event(EventKind::ToolStart, None, Duration::zero());
        event.session_id = "new".into();
        store.ingest(event).await;
        assert!(store.snapshot().await.iter().all(|s| s.session_id != "s0"));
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
        let session = store.ingest(stop).await.unwrap();
        assert_eq!(session.state, ActivityState::Idle);
        assert_eq!(session.active_tool, None);
    }

    #[tokio::test]
    async fn debounced_state_is_applied_after_dwell() {
        let store = LabStore::new(false);
        let t0 = Utc::now();
        store.ingest(sample_event("s1", EventKind::ToolStart, Some("Read"), t0)).await;
        let next = sample_event("s1", EventKind::ToolStart, Some("Bash"), t0 + Duration::milliseconds(100));
        assert_eq!(store.ingest(next).await.unwrap().state, ActivityState::Reading);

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

    #[tokio::test]
    async fn redelivered_event_is_counted_once() {
        let store = LabStore::new(false);
        let event = sample_event("s1", EventKind::ToolStart, Some("Bash"), Utc::now());
        store.ingest(event.clone()).await;
        assert_eq!(store.ingest(event.clone()).await.unwrap().metrics.tool_calls, 1);

        let mut other = event;
        other.event_id = "another".into();
        assert_eq!(store.ingest(other).await.unwrap().metrics.tool_calls, 2);
    }

    #[tokio::test]
    async fn events_without_an_id_are_never_treated_as_duplicates() {
        let store = LabStore::new(false);
        let mut event = sample_event("s1", EventKind::ToolStart, Some("Bash"), Utc::now());
        event.event_id = String::new();
        store.ingest(event.clone()).await;
        assert_eq!(store.ingest(event).await.unwrap().metrics.tool_calls, 2);
    }

    #[tokio::test]
    async fn live_sessions_are_capped_by_evicting_offline_then_oldest() {
        const LIMIT: usize = 500;
        let store = LabStore::new(false);
        let t0 = Utc::now();
        for i in 0..LIMIT {
            // s1 is newer than s0 but offline, so it goes first.
            let kind = if i == 1 { EventKind::SessionEnd } else { EventKind::ToolStart };
            let ts = t0 + Duration::seconds(i as i64);
            store.ingest(sample_event(&format!("s{i}"), kind, None, ts)).await;
        }
        let mut rx = store.subscribe();

        for (new, evicted) in [("n1", "s1"), ("n2", "s0")] {
            let ts = t0 + Duration::seconds(LIMIT as i64);
            store.ingest(sample_event(new, EventKind::ToolStart, None, ts)).await;
            let ids: Vec<String> =
                store.snapshot().await.into_iter().map(|s| s.session_id).collect();
            assert_eq!(ids.len(), LIMIT);
            assert!(ids.iter().any(|id| id == new));
            assert!(!ids.iter().any(|id| id == evicted), "{evicted}");
            assert!(matches!(
                rx.try_recv(),
                Ok(ServerMessage::SessionRemoved { session_id }) if session_id == evicted
            ));
            assert!(matches!(rx.try_recv(), Ok(ServerMessage::SessionUpsert { .. })));
        }
    }

    #[tokio::test(start_paused = true)]
    async fn timer_from_an_earlier_dwell_window_does_not_apply_a_newer_state() {
        let store = LabStore::new(false);
        let t0 = Utc::now();
        let at = |ms: i64| t0 + Duration::milliseconds(ms);
        let sleep = |ms: u64| tokio::time::sleep(std::time::Duration::from_millis(ms));

        store.ingest(sample_event("s1", EventKind::ToolStart, Some("Read"), t0)).await;
        store.ingest(sample_event("s1", EventKind::ToolStart, Some("Bash"), at(10))).await;
        sleep(300).await;
        // The approval closes the first window; Edit then starts its own dwell.
        store.ingest(sample_event("s1", EventKind::ApprovalRequested, None, at(310))).await;
        store.ingest(sample_event("s1", EventKind::ToolStart, Some("Edit"), at(320))).await;
        store.ingest(sample_event("s1", EventKind::ToolStart, Some("Bash"), at(330))).await;

        sleep(600).await;
        assert_eq!(store.snapshot().await[0].state, ActivityState::Coding);
        sleep(300).await;
        assert_eq!(store.snapshot().await[0].state, ActivityState::Terminal);
    }

    #[tokio::test(start_paused = true)]
    async fn steady_events_do_not_postpone_the_pending_state() {
        let store = LabStore::new(false);
        let t0 = Utc::now();
        store.ingest(sample_event("s1", EventKind::ToolStart, Some("Read"), t0)).await;
        for i in 1..=4 {
            let ts = t0 + Duration::milliseconds(i * 300);
            store.ingest(sample_event("s1", EventKind::ToolStart, Some("Bash"), ts)).await;
            tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        }
        assert_eq!(store.snapshot().await[0].state, ActivityState::Terminal);
    }

    #[tokio::test]
    async fn retains_150_activity_entries_and_computes_tool_duration() {
        let store = LabStore::new(false);
        let t0 = Utc::now();

        let mut start = sample_event("s1", EventKind::ToolStart, Some("Bash"), t0);
        start.payload.description = Some("Run tests".into());
        start.payload.detail = Some("cargo test --offline".into());
        store.ingest(start).await;

        let mut end = sample_event(
            "s1",
            EventKind::ToolEnd,
            Some("Bash"),
            t0 + Duration::milliseconds(1450),
        );
        end.payload.exit_code = Some(0);
        let updated = store.ingest(end).await.unwrap();
        assert_eq!(updated.recent_activity[0].description.as_deref(), Some("Run tests"));
        assert_eq!(updated.recent_activity[0].detail.as_deref(), Some("cargo test --offline"));
        assert_eq!(updated.recent_activity[0].duration_ms, Some(1450));
        assert_eq!(updated.recent_activity[0].exit_code, Some(0));
        assert_eq!(updated.recent_activity[1].duration_ms, Some(1450));
        assert_eq!(updated.recent_activity[1].exit_code, Some(0));

        for i in 0..160 {
            let ts = t0 + Duration::seconds(10 + i);
            store
                .ingest(sample_event("s1", EventKind::ToolStart, Some("Read"), ts))
                .await;
        }
        let session = &store.snapshot().await[0];
        assert_eq!(session.recent_activity.len(), 150);
    }

    #[tokio::test]
    async fn backfill_matches_tool_and_target_on_shared_timestamps() {
        let store = LabStore::new(false);
        let t0 = Utc::now();

        let mut first = sample_event("s1", EventKind::ToolStart, Some("Read"), t0);
        first.payload.target = Some("src/a.rs".into());
        let mut second = sample_event("s1", EventKind::ToolStart, Some("Read"), t0);
        second.payload.target = Some("src/b.rs".into());
        let mut third = sample_event("s1", EventKind::ToolStart, Some("Bash"), t0);
        third.payload.target = Some("cargo test".into());
        store.ingest(first).await;
        store.ingest(second).await;
        store.ingest(third).await;

        let mut end = sample_event("s1", EventKind::ToolEnd, Some("Read"), t0 + Duration::milliseconds(600));
        end.payload.target = Some("src/a.rs".into());
        end.payload.exit_code = Some(0);
        let updated = store.ingest(end).await.unwrap();

        assert_eq!(updated.recent_activity[0].duration_ms, Some(600));
        assert_eq!(updated.recent_activity[0].exit_code, Some(0));
        assert_eq!(updated.recent_activity[1].duration_ms, None);
        assert_eq!(updated.recent_activity[2].duration_ms, None);
    }

    #[tokio::test]
    async fn unrelated_error_preserves_running_tool_duration_tracking() {
        let store = LabStore::new(false);
        let t0 = Utc::now();

        store.ingest(sample_event("s1", EventKind::ToolStart, Some("Bash"), t0)).await;
        let mut err = sample_event("s1", EventKind::Error, None, t0 + Duration::milliseconds(200));
        err.payload.target = None;
        let after_err = store.ingest(err).await.unwrap();
        assert_eq!(after_err.active_tool, None);
        assert_eq!(after_err.recent_activity[0].duration_ms, None);
        assert_eq!(after_err.recent_activity[1].duration_ms, None);

        let end = sample_event("s1", EventKind::ToolEnd, Some("Bash"), t0 + Duration::milliseconds(900));
        let after_end = store.ingest(end).await.unwrap();
        assert_eq!(after_end.recent_activity[0].duration_ms, Some(900));
        assert_eq!(after_end.recent_activity[2].duration_ms, Some(900));
    }

    #[tokio::test]
    async fn lan_mode_strips_detail_but_keeps_redacted_description() {
        let store = LabStore::with_lan(false, true);
        let mut event = sample_event("s1", EventKind::ToolStart, Some("Bash"), Utc::now());
        event.payload.description = Some("Build project".into());
        event.payload.detail = Some("cargo build --release".into());

        let session = store.ingest(event).await.unwrap();
        assert_eq!(session.recent_activity[0].description.as_deref(), Some("Build project"));
        assert_eq!(session.recent_activity[0].detail, None);
    }

    #[tokio::test]
    async fn error_messages_reach_the_activity_only_without_lan() {
        for (lan, expected) in [(false, Some("no such file")), (true, None)] {
            let store = LabStore::with_lan(false, lan);
            let mut event = sample_event("s1", EventKind::Error, Some("Bash"), Utc::now());
            event.payload.error_message = Some("no such file".into());
            let session = store.ingest(event).await.unwrap();
            assert_eq!(session.recent_activity[0].error_message.as_deref(), expected);
        }
    }

    #[tokio::test]
    async fn remove_session_deletes_and_broadcasts() {
        let store = LabStore::new(false);
        store
            .ingest(sample_event("s1", EventKind::SessionStart, None, Utc::now()))
            .await;
        let mut rx = store.subscribe();

        assert_eq!(store.remove_session("s1").await, Dismissal::Removed);
        assert_eq!(store.remove_session("s1").await, Dismissal::NotFound);
        assert!(store.snapshot().await.is_empty());
        assert!(matches!(
            rx.try_recv(),
            Ok(ServerMessage::SessionRemoved { session_id }) if session_id == "s1"
        ));
    }
}
