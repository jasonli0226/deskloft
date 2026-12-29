//! Desks of launched agents. Such a desk has a `terminal_id` and follows its terminal: it stays
//! until the terminal is removed, and is offline only when the agent has ended.
//!
//! Always look a desk up by its `terminal_id`. Its session ID may be that of a telemetry session.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque};
use std::path::Path;
use std::time::Duration;

use futures_util::future::join_all;
use uuid::Uuid;

use crate::model::{ActivityState, AgentSession, ControlMode, ServerMessage, SessionMetrics};
use crate::redact::redact_text;
use crate::state::{default_display_name, LabStore};
use crate::terminal::{run_blocking, Terminal, TerminalStatus, Terminals};
use crate::{git, hook};

const SESSION_PREFIX: &str = "launch:";
/// A folder on a network drive that hangs costs the desk its branch, but does not block others.
const BRANCH_TIME_LIMIT: Duration = Duration::from_secs(2);

type Sessions = BTreeMap<String, AgentSession>;

impl LabStore {
    /// Brings the desks up to date with `terminals`. Overlapping calls take turns, and each one
    /// takes the list when it is its turn, so an older list never undoes a newer one.
    pub async fn sync_desks(&self, terminals: &Terminals) {
        let _order = self.desk_order.lock().await;
        self.sync_terminals(&terminals.all().await).await;
    }

    /// Makes the desks match `terminals`, which must be the full list: adds, updates and removes.
    /// Broadcasts only real changes. Callers that can overlap use `sync_desks` instead.
    pub async fn sync_terminals(&self, terminals: &[Terminal]) {
        // Reads files, so it comes before the lock.
        let mut branches = self.branches_of_new_desks(terminals).await;
        let host_id = hook::host_name();

        let mut sessions = self.sessions.write().await;
        for session_id in ended_desks(&sessions, terminals) {
            sessions.remove(&session_id);
            let _ = self.tx.send(ServerMessage::SessionRemoved { session_id });
        }
        let mut desks = desks_by_terminal(&sessions);
        for terminal in terminals {
            let terminal_id = terminal.meta.terminal_id;
            let changed = match desks.remove(&terminal_id.to_string()) {
                Some(session_id) => sessions
                    .get_mut(&session_id)
                    .and_then(|desk| follow(desk, terminal).then(|| desk.clone())),
                None => {
                    let branch = branches.remove(&terminal_id);
                    let desk = launch_desk(terminal, host_id.clone(), branch);
                    sessions.insert(desk.session_id.clone(), desk.clone());
                    Some(desk)
                }
            };
            if let Some(session) = changed {
                let _ = self.tx.send(ServerMessage::SessionUpsert { session });
            }
        }
    }

    async fn branches_of_new_desks(&self, terminals: &[Terminal]) -> HashMap<Uuid, String> {
        let known = desks_by_terminal(&*self.sessions.read().await);
        let lookups = terminals
            .iter()
            .filter(|terminal| !known.contains_key(&terminal.meta.terminal_id.to_string()))
            .map(|terminal| async {
                let folder = terminal.meta.workspace.clone();
                let branch = run_blocking(BRANCH_TIME_LIMIT, move || branch_of(&folder)).await;
                Some((terminal.meta.terminal_id, branch.ok()??))
            });
        join_all(lookups).await.into_iter().flatten().collect()
    }
}

fn branch_of(folder: &Path) -> Option<String> {
    git::branch(folder).as_deref().map(redact_text)
}

/// Session IDs by terminal ID.
fn desks_by_terminal(sessions: &Sessions) -> HashMap<String, String> {
    sessions
        .values()
        .filter_map(|session| Some((session.terminal_id.clone()?, session.session_id.clone())))
        .collect()
}

/// The desks whose terminal is gone, and all sub-agents below them.
fn ended_desks(sessions: &Sessions, terminals: &[Terminal]) -> BTreeSet<String> {
    let listed: HashSet<String> =
        terminals.iter().map(|terminal| terminal.meta.terminal_id.to_string()).collect();
    let is_gone = |session: &&AgentSession| {
        session.terminal_id.as_ref().is_some_and(|id| !listed.contains(id))
    };
    let mut ended: BTreeSet<String> =
        sessions.values().filter(is_gone).map(|session| session.session_id.clone()).collect();
    let mut found = !ended.is_empty();
    while found {
        let children: Vec<String> = sessions
            .values()
            .filter(|session| session.terminal_id.is_none())
            .filter(|session| session.parent_session_id.as_ref().is_some_and(|p| ended.contains(p)))
            .filter(|session| !ended.contains(&session.session_id))
            .map(|session| session.session_id.clone())
            .collect();
        found = !children.is_empty();
        ended.extend(children);
    }
    ended
}

fn launch_desk(terminal: &Terminal, host_id: String, git_branch: Option<String>) -> AgentSession {
    let meta = &terminal.meta;
    let mut desk = AgentSession {
        session_id: format!("{SESSION_PREFIX}{}", meta.terminal_id),
        host_id,
        agent_kind: meta.agent_kind,
        display_name: default_display_name(meta.agent_kind).to_string(),
        control_mode: ControlMode::Tmux,
        parent_session_id: None,
        workspace_path: redact_text(&meta.workspace.to_string_lossy()),
        git_branch,
        pid: None,
        state: ActivityState::Idle,
        active_tool: None,
        active_target: None,
        started_at: meta.launched_at,
        last_event_at: meta.launched_at,
        metrics: SessionMetrics::default(),
        recent_activity: Vec::new(),
        terminal_id: Some(meta.terminal_id.to_string()),
        terminal_status: None,
        pending_state: None,
        dwell_window: 0,
        seen_event_ids: VecDeque::new(),
        active_tool_started_at: None,
    };
    follow(&mut desk, terminal);
    desk
}

/// Copies the state of `terminal` to its desk. Returns whether that changed anything.
fn follow(desk: &mut AgentSession, terminal: &Terminal) -> bool {
    let shown = |desk: &AgentSession| {
        (desk.control_mode, desk.pid, desk.terminal_status, desk.state, desk.active_tool.clone())
    };
    let before = shown(desk);
    desk.control_mode = ControlMode::Tmux;
    desk.pid = terminal.pid.filter(|_| terminal.status == TerminalStatus::Running);
    desk.terminal_status = Some(terminal.status);
    enforce_status(desk);
    shown(desk) != before
}

/// Corrects a desk after an event or a change of its terminal. Other sessions stay as they are.
pub(crate) fn enforce_status(session: &mut AgentSession) {
    let state = allowed_state(session.terminal_status, session.state);
    let has_ended = session.terminal_status.is_some_and(|s| s != TerminalStatus::Running);
    if state == session.state && !has_ended {
        return;
    }
    session.state = state;
    session.pending_state = None;
    session.active_tool = None;
    session.active_tool_started_at = None;
}

/// The state that a session may show instead of `state`, given the status of its terminal.
pub(crate) fn allowed_state(
    status: Option<TerminalStatus>,
    state: ActivityState,
) -> ActivityState {
    match (status, state) {
        (Some(TerminalStatus::Running), ActivityState::Offline) => ActivityState::Idle,
        (Some(TerminalStatus::Exited | TerminalStatus::Lost), _) => ActivityState::Offline,
        _ => state,
    }
}

#[cfg(test)]
mod tests;
