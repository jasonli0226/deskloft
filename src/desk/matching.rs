//! Finds the terminal of a session that reports activity. Pure: no locks and no file access.
//!
//! Prefers no link to a wrong one: whoever opens a desk with a terminal types into that agent.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use chrono::{DateTime, Duration, Utc};
use uuid::Uuid;

use super::pending::Pending;
use super::{launch_desk_id, Sessions};
use crate::model::{AgentEvent, AgentKind, AgentSession, EventKind};
use crate::redact::exact_path_text;
use crate::terminal::{Terminal, TerminalStatus};

/// How much later than the end of its terminal a log line must be to come from another process.
/// The ended agent may still write some lines.
pub(super) const AFTER_END_MARGIN: Duration = Duration::seconds(5);

/// How much later than the current link an event must be to show that the agent went on to its
/// session. An event gets its time when its hook runs. On a busy machine this can be a moment
/// after the agent has already left the session.
pub(super) const LATE_EVENT_MARGIN: Duration = Duration::seconds(5);

/// A launched terminal, and what the store remembers about it for matching.
#[derive(Debug, Clone)]
pub(crate) struct Launch {
    pub terminal: Terminal,
    /// See `launch_folders`.
    folders: Vec<String>,
    /// When the store first saw that the agent had ended.
    ended_at: Option<DateTime<Utc>>,
    /// Set for good once more than one pair was possible. What is left over later, for example
    /// because a quiet session was forgotten, need not be the right pair.
    ambiguous: bool,
    /// Time of the event that made the current link.
    pub linked_at: Option<DateTime<Utc>>,
    /// The last known PID of the agent, also after its end. Only to tell its late events from
    /// those of another process, never as a sign of life.
    pub pane_pid: Option<u32>,
    /// Sessions that gave this terminal back. They do not get it again.
    pub released: Vec<String>,
}

impl Launch {
    pub fn new(terminal: &Terminal, repo_root: Option<PathBuf>) -> Self {
        Self {
            terminal: terminal.clone(),
            folders: launch_folders(&terminal.meta.workspace, repo_root.as_deref()),
            ended_at: None,
            ambiguous: false,
            linked_at: None,
            pane_pid: None,
            released: Vec::new(),
        }
        .updated(terminal)
    }

    pub fn updated(&self, terminal: &Terminal) -> Self {
        let is_running = terminal.status == TerminalStatus::Running;
        let ended_at = (!is_running).then(|| self.ended_at.unwrap_or_else(Utc::now));
        let pane_pid = terminal.pid.or(self.pane_pid);
        Self { terminal: terminal.clone(), ended_at, pane_pid, ..self.clone() }
    }

    pub fn id(&self) -> Uuid {
        self.terminal.meta.terminal_id
    }

    fn is_running(&self) -> bool {
        self.terminal.status == TerminalStatus::Running
    }

    /// Whether `event` comes from inside this agent. Without a key, nothing speaks against it.
    fn is_proven_by(&self, event: &AgentEvent) -> bool {
        let expected = self.terminal.meta.key_hash.as_ref();
        expected.is_none_or(|hash| event.payload.launch_proof.as_ref() == Some(hash))
    }

    fn needs_key(&self) -> bool {
        self.is_running() && self.terminal.meta.key_hash.is_some()
    }

    /// The host of the launch desk, which exists only while no session has the terminal.
    fn unlinked_host<'a>(&self, sessions: &'a Sessions) -> Option<&'a str> {
        sessions.get(&launch_desk_id(self.id())).map(|desk| desk.host_id.as_str())
    }

    /// Whether `event` shows that `session`, which has this terminal, is not this agent: it is a
    /// sub-agent, or another process works on it since this one ended.
    pub fn is_left_by(&self, session: &AgentSession, event: &AgentEvent) -> bool {
        if event.host_id != session.host_id {
            return false;
        }
        event.payload.parent_session_id.is_some()
            || self.ended_at.is_some_and(|ended_at| {
                shows_other_process(event, session.agent_kind, self.pane_pid, ended_at)
            })
    }

    /// Whether `session` may be this agent, going by its kind, folder and start. A folder that
    /// is not known yet may turn out to be the right one.
    fn may_be(&self, session: &AgentSession, sessions: &Sessions) -> bool {
        let Some(started_at) = session.session_started_at else { return false };
        session.agent_kind == self.terminal.meta.agent_kind
            && is_matched_by_folder(session.agent_kind)
            && session.parent_session_id.is_none()
            && session.terminal_id.is_none()
            && started_at >= self.terminal.meta.launched_at
            && self.ended_at.is_none_or(|ended_at| started_at < ended_at)
            && !self.released.contains(&session.session_id)
            && session.session_folder.as_ref().is_none_or(|folder| self.folders.contains(folder))
            && self.unlinked_host(sessions) == Some(session.host_id.as_str())
    }
}

/// The launch folder and its repository root, written like the folders of sessions. Folders that
/// are not shown in full are left out, because others can look the same.
pub(super) fn launch_folders(workspace: &Path, repo_root: Option<&Path>) -> Vec<String> {
    [Some(workspace), repo_root].into_iter().flatten().filter_map(exact_path_text).collect()
}

/// Whether `event` cannot come from the agent that had the process `pane_pid` and ended at
/// `ended_at`. Heartbeats and guesses have no `logged_at`, so they never show this.
pub(super) fn shows_other_process(
    event: &AgentEvent,
    kind: AgentKind,
    pane_pid: Option<u32>,
    ended_at: DateTime<Utc>,
) -> bool {
    match kind {
        AgentKind::ClaudeCode => {
            pane_pid.is_some_and(|pane| event.payload.pid.is_some_and(|pid| pid != pane))
        }
        _ => event.payload.logged_at.is_some_and(|at| at > ended_at + AFTER_END_MARGIN),
    }
}

/// When `event` happened, but never later than now. A time in the future would keep all later
/// events from moving the link.
pub(super) fn happened_at(event: &AgentEvent) -> DateTime<Utc> {
    event.timestamp.min(Utc::now())
}

fn is_matched_by_folder(kind: AgentKind) -> bool {
    matches!(kind, AgentKind::Codex | AgentKind::Jas | AgentKind::Antigravity)
}

/// The session that has the terminal: a telemetry session, or else its launch desk.
pub(super) fn holder(sessions: &Sessions, terminal_id: Uuid) -> Option<&AgentSession> {
    let id = terminal_id.to_string();
    sessions.values().find(|session| session.terminal_id.as_ref() == Some(&id))
}

/// The running Claude Code terminal of this process, if a session or launch desk of `host_id`
/// has it.
fn terminal_of_pid<'a>(
    pid: u32,
    host_id: &str,
    sessions: &'a Sessions,
    launches: &'a [Launch],
) -> Option<(&'a Launch, &'a AgentSession)> {
    let launch = launches.iter().find(|launch| {
        launch.is_running()
            && launch.terminal.meta.agent_kind == AgentKind::ClaudeCode
            && launch.terminal.pid == Some(pid)
    })?;
    let holder = holder(sessions, launch.id()).filter(|holder| holder.host_id == host_id)?;
    Some((launch, holder))
}

/// Whether `event` is about a running launched agent, or one of its sub-agents, but does not come
/// from it. It could hide an approval, for example.
pub(super) fn is_unproven(event: &AgentEvent, sessions: &Sessions, launches: &[Launch]) -> bool {
    // Another launched agent may resume the session.
    let has_key = launches.iter().any(|launch| launch.needs_key() && launch.is_proven_by(event));
    let guarded: Vec<&Launch> = launches
        .iter()
        .filter(|launch| match launch.terminal.meta.agent_kind {
            AgentKind::ClaudeCode => launch.needs_key() && !has_key,
            _ => launch.is_running() && event.payload.from_client,
        })
        .collect();
    if guarded.is_empty() {
        return false;
    }
    let is_held = |session: &AgentSession| {
        let has_terminal = |launch: &&Launch| session.terminal_id == Some(launch.id().to_string());
        guarded.iter().any(has_terminal)
    };
    // The hub chose the ID at the launch, and others can guess it before the agent uses it.
    let is_reserved = |session_id: &String| {
        let mut reserved = guarded.iter().map(|l| l.terminal.meta.agent_session_id.as_ref());
        reserved.any(|reserved| reserved == Some(session_id))
    };
    let named_parent = event.payload.parent_session_id.as_ref();
    [Some(&event.session_id), named_parent].into_iter().flatten().any(|session_id| {
        is_reserved(session_id) || with_ancestors(sessions, session_id).into_iter().any(is_held)
    })
}

/// The session and those above it. Ends also if the parents form a circle.
fn with_ancestors<'a>(sessions: &'a Sessions, session_id: &str) -> Vec<&'a AgentSession> {
    let mut found: Vec<&AgentSession> = Vec::new();
    let mut next = sessions.get(session_id);
    while let Some(session) = next.filter(|s| found.iter().all(|f| f.session_id != s.session_id)) {
        found.push(session);
        next = session.parent_session_id.as_ref().and_then(|parent| sessions.get(parent));
    }
    found
}

/// The terminal that the session of `event` gets, or already has. `sessions` includes the
/// changes of the event.
pub(crate) fn matching_terminal(
    event: &AgentEvent,
    is_new_session: bool,
    sessions: &Sessions,
    launches: &[Launch],
    pending: &[Pending],
) -> Option<Uuid> {
    let session = sessions.get(&event.session_id)?;
    // Antigravity may name the parent only after the first events.
    let is_sub_agent =
        session.parent_session_id.is_some() || event.payload.parent_session_id.is_some();
    // The end of a session is no sign that it is the current one.
    if is_sub_agent || event.kind == EventKind::SessionEnd {
        return None;
    }
    let id = match session.agent_kind {
        AgentKind::ClaudeCode => match_by_pid(event, is_new_session, session, sessions, launches),
        AgentKind::PiAgent => match_by_id(session, sessions, launches),
        kind if is_matched_by_folder(kind) => match_by_folder(session, sessions, launches, pending),
        _ => None,
    }?;
    let launch = launches.iter().find(|launch| launch.id() == id)?;
    (!launch.released.contains(&session.session_id)).then_some(id)
}

fn match_by_pid(
    event: &AgentEvent,
    is_new_session: bool,
    session: &AgentSession,
    sessions: &Sessions,
    launches: &[Launch],
) -> Option<Uuid> {
    // A PID means nothing on another host.
    let pid = event.payload.pid.filter(|_| event.host_id == session.host_id)?;
    let (launch, holder) = terminal_of_pid(pid, &session.host_id, sessions, launches)
        .filter(|(launch, _)| launch.is_proven_by(event))?;
    let is_start = event.kind == EventKind::SessionStart;
    let has_no_session = holder.session_id == launch_desk_id(launch.id());
    let takes_link = if has_no_session {
        // Two processes can have the same session open. The one that started it last has it.
        is_start || !has_running_terminal(session, launches)
    } else {
        // Sub-agents can outlive the session that started them.
        let is_from_sub_agent =
            matches!(event.kind, EventKind::SubagentSpawn | EventKind::SubagentEnd);
        launch.linked_at.is_none_or(|linked_at| {
            // One from before the current link is late. One from just after it may be, too,
            // unless it opens the session. A clearly later one makes up for a lost start.
            let since_link = happened_at(event) - linked_at;
            let opens_session = is_start || is_new_session;
            (opens_session && since_link >= Duration::zero())
                || (!is_from_sub_agent && since_link > LATE_EVENT_MARGIN)
        })
    };
    takes_link.then(|| launch.id())
}

fn has_running_terminal(session: &AgentSession, launches: &[Launch]) -> bool {
    session.terminal_id.as_ref().is_some_and(|id| {
        launches.iter().any(|launch| launch.is_running() && launch.id().to_string() == *id)
    })
}

fn match_by_id(session: &AgentSession, sessions: &Sessions, launches: &[Launch]) -> Option<Uuid> {
    let launch = launches.iter().find(|launch| {
        let meta = &launch.terminal.meta;
        launch.is_running()
            && meta.agent_kind == session.agent_kind
            && meta.agent_session_id.as_ref() == Some(&session.session_id)
    })?;
    let is_free = launch.unlinked_host(sessions) == Some(session.host_id.as_str());
    is_free.then(|| launch.id())
}

/// Needs `mark_ambiguous` first, which remembers what this only sees for the moment.
fn match_by_folder(
    session: &AgentSession,
    sessions: &Sessions,
    launches: &[Launch],
    pending: &[Pending],
) -> Option<Uuid> {
    session.session_folder.as_ref()?;
    // It may belong to an agent whose terminal is not in `launches` yet. A later event decides.
    if pending.iter().any(|launch| launch.may_be(session)) {
        return None;
    }
    let mut possible = launches.iter().filter(|launch| launch.may_be(session, sessions));
    let (Some(launch), None) = (possible.next(), possible.next()) else { return None };
    let is_only_session = sessions
        .values()
        .filter(|other| other.session_id != session.session_id)
        .all(|other| !launch.may_be(other, sessions));
    (launch.is_running() && !launch.ambiguous && is_only_session).then(|| launch.id())
}

/// Marks the launches that fit more than one session, or that share a session with another
/// launch. Sessions without a known folder do not count yet; they only make others wait.
pub(super) fn mark_ambiguous(sessions: &Sessions, launches: &mut [Launch]) {
    let mut sessions_per_launch: HashMap<Uuid, usize> = HashMap::new();
    let mut shared: Vec<Uuid> = Vec::new();
    for session in sessions.values().filter(|session| session.session_folder.is_some()) {
        let fitting = launches.iter().filter(|launch| launch.may_be(session, sessions));
        let ids: Vec<Uuid> = fitting.map(Launch::id).collect();
        ids.iter().for_each(|id| *sessions_per_launch.entry(*id).or_default() += 1);
        if ids.len() > 1 {
            shared.extend(ids);
        }
    }
    for launch in launches {
        let id = launch.id();
        let has_rivals = sessions_per_launch.get(&id).is_some_and(|count| *count > 1);
        launch.ambiguous |= has_rivals || shared.contains(&id);
    }
}

/// The PID of the terminal whose agent has left this session for another one. Late events of
/// the session, with or without a PID, do not change that. Another process does.
pub(super) fn replaced_in(
    event: &AgentEvent,
    sessions: &Sessions,
    launches: &[Launch],
) -> Option<u32> {
    let session = sessions.get(&event.session_id)?;
    let is_candidate = session.agent_kind == AgentKind::ClaudeCode
        && session.terminal_id.is_none()
        && session.parent_session_id.is_none();
    let pid = event.payload.pid.or(session.replaced_in).filter(|_| is_candidate)?;
    let (launch, holder) = terminal_of_pid(pid, &session.host_id, sessions, launches)?;
    (holder.session_id != launch_desk_id(launch.id())).then_some(pid)
}
