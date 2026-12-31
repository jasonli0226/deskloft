//! Desks of launched agents. Such a desk has a `terminal_id` and follows its terminal: it stays
//! until the terminal is removed, and is offline only when the agent has ended.
//!
//! A launch desk (`launch:<terminal_id>`) stands in until the agent reports activity. Then that
//! session takes over the terminal, and the launch desk goes away.
//!
//! Always look a desk up by its `terminal_id`. Its session ID may be that of a telemetry session.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{MutexGuard, PoisonError};
use std::time::Duration;

use chrono::{DateTime, Utc};
use futures_util::future::join_all;
use uuid::Uuid;

pub(crate) use self::matching::Launch;
pub(crate) use self::pending::PendingLaunches;
pub(crate) use self::stopped::StoppedSessions;
use self::matching::{
    happened_at, holder, is_unproven, mark_ambiguous, matching_terminal, replaced_in,
};
use crate::calls::OpenCalls;
use crate::model::{
    ActivityState, AgentEvent, AgentSession, ControlMode, ServerMessage, SessionMetrics,
};
use crate::redact::redact_text;
use crate::state::{default_display_name, LabStore};
use crate::terminal::{run_blocking, Terminal, TerminalStatus, Terminals};
use crate::{git, hook};

mod matching;
mod pending;
mod stopped;

const SESSION_PREFIX: &str = "launch:";
/// A folder on a network drive that hangs costs the desk its branch and the match by repository
/// root, but does not block others.
const FOLDER_TIME_LIMIT: Duration = Duration::from_secs(2);

type Sessions = BTreeMap<String, AgentSession>;

/// What the disk says about a launch folder.
#[derive(Default)]
struct FolderFacts {
    branch: Option<String>,
    repo_root: Option<PathBuf>,
}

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
        let mut facts = self.folders_of_new_desks(terminals).await;
        let host_id = hook::host_name();

        let mut sessions = self.sessions.write().await;
        self.remove_ended_desks(&mut sessions, terminals);
        update_launches(&mut self.launches(), terminals, &facts);
        let mut desks = desks_by_terminal(&sessions);
        for terminal in terminals {
            let terminal_id = terminal.meta.terminal_id;
            let changed = match desks.remove(&terminal_id.to_string()) {
                Some(session_id) => sessions
                    .get_mut(&session_id)
                    .and_then(|desk| follow(desk, terminal).then(|| desk.clone())),
                None => {
                    let branch = facts.remove(&terminal_id).and_then(|facts| facts.branch);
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

    /// Removes the desks whose terminal is gone, with their sub-agents, and remembers them.
    /// Comes before the launches are updated, which still know the PIDs.
    fn remove_ended_desks(&self, sessions: &mut Sessions, terminals: &[Terminal]) {
        let launches = self.launches();
        for desk in ended_desks(sessions, terminals) {
            let family = with_sub_agents(sessions, &desk.session_id);
            let launch = holder_launch(&launches, &desk);
            self.stopped().remember(&desk, &family, launch.and_then(|launch| launch.pane_pid));
            for session_id in family {
                sessions.remove(&session_id);
                let _ = self.tx.send(ServerMessage::SessionRemoved { session_id });
            }
        }
    }

    /// Whether `event` is a leftover of an agent whose terminal was removed.
    pub(crate) fn is_leftover(&self, sessions: &Sessions, event: &AgentEvent) -> bool {
        self.stopped().ignores(event, sessions)
    }

    /// Whether `event` must not change anything, because it is about a launched agent but
    /// does not come from it.
    pub(crate) fn lacks_proof(&self, sessions: &Sessions, event: &AgentEvent) -> bool {
        is_unproven(event, sessions, &self.launches())
    }

    /// Whether `pid` is a launched agent that is still running.
    pub(crate) fn is_launched_process(&self, pid: u32) -> bool {
        self.launches().iter().any(|launch| launch.terminal.pid == Some(pid))
    }

    async fn folders_of_new_desks(&self, terminals: &[Terminal]) -> HashMap<Uuid, FolderFacts> {
        let known = desks_by_terminal(&*self.sessions.read().await);
        let lookups = terminals
            .iter()
            .filter(|terminal| !known.contains_key(&terminal.meta.terminal_id.to_string()))
            .map(|terminal| async {
                let folder = terminal.meta.workspace.clone();
                let facts = run_blocking(FOLDER_TIME_LIMIT, move || folder_facts(&folder)).await;
                (terminal.meta.terminal_id, facts.unwrap_or_default())
            });
        join_all(lookups).await.into_iter().collect()
    }

    fn launches(&self) -> MutexGuard<'_, Vec<Launch>> {
        self.launches.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn stopped(&self) -> MutexGuard<'_, StoppedSessions> {
        self.stopped.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Takes the terminal from the session of `event` if the event shows that it belongs to
    /// another process. Comes before the event is applied, because the rules of launched desks
    /// would hide its state. The next sync gives the terminal its launch desk back.
    pub(crate) fn release_terminal(&self, sessions: &mut Sessions, event: &AgentEvent) {
        let Some(session) = sessions.get_mut(&event.session_id) else { return };
        let Some(terminal_id) = session.terminal_id.clone() else { return };
        let mut launches = self.launches();
        let launch = launches.iter_mut().find(|launch| launch.id().to_string() == terminal_id);
        if let Some(launch) = launch.filter(|launch| launch.is_left_by(session, event)) {
            detach(session);
            launch.released.push(session.session_id.clone());
        }
    }

    /// Gives the sessions of `applied` their terminals, then broadcasts every session that
    /// changed once. Each entry is an event and whether it created its session.
    pub(crate) fn link_and_broadcast(
        &self,
        sessions: &mut Sessions,
        applied: &[(&AgentEvent, bool)],
    ) {
        let mut launches = self.launches();
        // Read while `sessions` is locked: what is no longer pending is in `launches` by now.
        let pending = self.pending.list();
        mark_ambiguous(sessions, &mut launches);
        let mut changed: Vec<String> = Vec::new();
        let mut removed = Vec::new();
        for (event, is_new) in applied {
            changed.push(event.session_id.clone());
            let matching = matching_terminal(event, *is_new, sessions, &launches, &pending);
            if let Some(id) = matching {
                let launch = launches.iter_mut().find(|launch| launch.id() == id);
                match launch.and_then(|launch| link(sessions, event, launch)) {
                    Some(Previous::LaunchDesk(session_id)) => removed.push(session_id),
                    Some(Previous::Session(session_id)) => changed.push(session_id),
                    None => {}
                }
            } else {
                let pid = replaced_in(event, sessions, &launches);
                if let Some(session) = sessions.get_mut(&event.session_id) {
                    set_replaced(session, pid);
                }
            }
        }
        let mut sent = HashSet::new();
        // Some may be gone again, because the store was full.
        for session in changed.iter().filter_map(|session_id| sessions.get(session_id)) {
            if sent.insert(&session.session_id) {
                let _ = self.tx.send(ServerMessage::SessionUpsert { session: session.clone() });
            }
        }
        // Last, so there is always a desk for the terminal.
        for session_id in removed {
            let _ = self.tx.send(ServerMessage::SessionRemoved { session_id });
        }
    }
}

/// What had the terminal before a link.
enum Previous {
    /// Removed.
    LaunchDesk(String),
    /// Goes on without the terminal.
    Session(String),
}

/// Moves the terminal to the session of `event`. `None` if it was already there.
fn link(sessions: &mut Sessions, event: &AgentEvent, launch: &mut Launch) -> Option<Previous> {
    let previous = holder(sessions, launch.id())?.session_id.clone();
    if previous == event.session_id {
        return None;
    }
    let session = sessions.get_mut(&event.session_id)?;
    session.terminal_id = Some(launch.id().to_string());
    session.replaced_in = None;
    follow(session, &launch.terminal);
    let linked_at = happened_at(event);
    launch.linked_at = Some(linked_at);

    if previous == launch_desk_id(launch.id()) {
        sessions.remove(&previous);
        return Some(Previous::LaunchDesk(previous));
    }
    let left = sessions.get_mut(&previous)?;
    unlink(left, launch.terminal.pid, linked_at);
    Some(Previous::Session(previous))
}

/// Makes the desk of a terminal an ordinary session. Its PID was that of the terminal.
fn detach(session: &mut AgentSession) {
    session.terminal_id = None;
    session.terminal_status = None;
    session.control_mode = ControlMode::Readonly;
    session.pid = None;
}

/// Takes the terminal from a session that its agent has left at `ended_at`.
fn unlink(session: &mut AgentSession, pane_pid: Option<u32>, ended_at: DateTime<Utc>) {
    detach(session);
    // It is removed some time after its end, not after its last activity.
    session.last_event_at = session.last_event_at.max(ended_at);
    session.heard_at = session.heard_at.max(ended_at);
    set_replaced(session, pane_pid);
}

/// Ends a session whose agent went on to another one in the process `pid`. That process lives
/// on, so its PID must not keep this session alive. `None` if this has not happened.
fn set_replaced(session: &mut AgentSession, pid: Option<u32>) {
    session.replaced_in = pid;
    if pid.is_some() {
        session.pid = None;
        set_state(session, ActivityState::Offline);
    }
}

fn update_launches(
    launches: &mut Vec<Launch>,
    terminals: &[Terminal],
    facts: &HashMap<Uuid, FolderFacts>,
) {
    let updated = terminals.iter().map(|terminal| {
        let id = terminal.meta.terminal_id;
        let known = launches.iter().find(|launch| launch.id() == id);
        known.map(|launch| launch.updated(terminal)).unwrap_or_else(|| {
            let repo_root = facts.get(&id).and_then(|facts| facts.repo_root.clone());
            Launch::new(terminal, repo_root)
        })
    });
    *launches = updated.collect();
}

fn folder_facts(folder: &Path) -> FolderFacts {
    FolderFacts {
        branch: git::branch(folder).as_deref().map(redact_text),
        repo_root: git::repo_root(folder),
    }
}

fn launch_desk_id(terminal_id: Uuid) -> String {
    format!("{SESSION_PREFIX}{terminal_id}")
}

/// Session IDs by terminal ID.
fn desks_by_terminal(sessions: &Sessions) -> HashMap<String, String> {
    sessions
        .values()
        .filter_map(|session| Some((session.terminal_id.clone()?, session.session_id.clone())))
        .collect()
}

/// The launch whose terminal `desk` has.
fn holder_launch<'a>(launches: &'a [Launch], desk: &AgentSession) -> Option<&'a Launch> {
    launches.iter().find(|launch| Some(launch.id().to_string()) == desk.terminal_id)
}

/// The desks whose terminal is gone.
fn ended_desks(sessions: &Sessions, terminals: &[Terminal]) -> Vec<AgentSession> {
    let listed: HashSet<String> =
        terminals.iter().map(|terminal| terminal.meta.terminal_id.to_string()).collect();
    let is_gone = |session: &&AgentSession| {
        session.terminal_id.as_ref().is_some_and(|id| !listed.contains(id))
    };
    sessions.values().filter(is_gone).cloned().collect()
}

/// A session and all sub-agents below it. Those with their own terminal do not count.
fn with_sub_agents(sessions: &Sessions, session_id: &str) -> BTreeSet<String> {
    let mut family = BTreeSet::from([session_id.to_string()]);
    loop {
        let children: Vec<String> = sessions
            .values()
            .filter(|session| session.terminal_id.is_none())
            .filter(|session| session.parent_session_id.as_ref().is_some_and(|p| family.contains(p)))
            .filter(|session| !family.contains(&session.session_id))
            .map(|session| session.session_id.clone())
            .collect();
        if children.is_empty() {
            return family;
        }
        family.extend(children);
    }
}

fn launch_desk(terminal: &Terminal, host_id: String, git_branch: Option<String>) -> AgentSession {
    let meta = &terminal.meta;
    let mut desk = AgentSession {
        session_id: launch_desk_id(meta.terminal_id),
        host_id,
        agent_kind: meta.agent_kind,
        display_name: default_display_name(meta.agent_kind).to_string(),
        task_name: None,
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
        approval: None,
        heard_at: meta.launched_at,
        pending_state: None,
        dwell_window: 0,
        seen_event_ids: VecDeque::new(),
        open_calls: OpenCalls::default(),
        active_tool_started_at: None,
        session_started_at: None,
        session_folder: None,
        replaced_in: None,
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
    set_state(session, state);
}

/// Sets the state of a session that does nothing.
fn set_state(session: &mut AgentSession, state: ActivityState) {
    session.state = state;
    session.pending_state = None;
    session.open_calls.clear();
    session.active_tool = None;
    session.active_tool_started_at = None;
    session.approval = None;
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
