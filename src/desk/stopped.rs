//! Sessions whose terminal was removed. Their logs can still look busy, and their last events
//! can arrive late. Neither may bring a desk back.

use std::collections::{BTreeSet, VecDeque};

use chrono::{DateTime, Utc};

use super::matching::{shows_other_process, AFTER_END_MARGIN};
use super::Sessions;
use crate::model::{AgentEvent, AgentKind, AgentSession, EventKind};

/// Twice what the store holds. The oldest ones are forgotten first.
pub(super) const MAX_STOPPED: usize = 1000;

#[derive(Debug, Clone)]
struct Stopped {
    session_id: String,
    host_id: String,
    agent_kind: AgentKind,
    terminal_id: String,
    pane_pid: Option<u32>,
    removed_at: DateTime<Utc>,
}

impl Stopped {
    /// Removal confirmed that the launched process ended, so a later Claude hook without a PID
    /// (such as a tool or approval prompt) must come from another process.
    fn shows_new_activity(&self, event: &AgentEvent) -> bool {
        shows_other_process(event, self.agent_kind, self.pane_pid, self.removed_at)
            || (self.agent_kind == AgentKind::ClaudeCode
                && event.payload.pid.is_none()
                && event.kind != EventKind::SessionEnd
                && event.timestamp > self.removed_at + AFTER_END_MARGIN)
    }
}

/// The linked sessions of removed terminals, and their sub-agents. Oldest first.
#[derive(Debug, Default)]
pub(crate) struct StoppedSessions(VecDeque<Stopped>);

impl StoppedSessions {
    /// Remembers `desk`, whose terminal is removed now, and the sessions of its `family`.
    pub fn remember(
        &mut self,
        desk: &AgentSession,
        family: &BTreeSet<String>,
        pane_pid: Option<u32>,
    ) {
        let removed_at = Utc::now();
        self.0.retain(|old| old.host_id != desk.host_id || !family.contains(&old.session_id));
        self.0.extend(family.iter().map(|session_id| Stopped {
            session_id: session_id.clone(),
            host_id: desk.host_id.clone(),
            agent_kind: desk.agent_kind,
            terminal_id: desk.terminal_id.clone().unwrap_or_default(),
            pane_pid,
            removed_at,
        }));
        let excess = self.0.len().saturating_sub(MAX_STOPPED);
        self.0.drain(..excess);
    }

    /// Whether `event` is a leftover of a stopped agent. If it is new activity instead, its
    /// session becomes an ordinary one.
    pub fn ignores(&mut self, event: &AgentEvent, sessions: &Sessions) -> bool {
        // It came back earlier, by new activity.
        let is_ordinary =
            sessions.get(&event.session_id).is_some_and(|known| known.host_id == event.host_id);
        if is_ordinary {
            return false;
        }
        let own = self.find(&event.session_id, event);
        let parent = event.payload.parent_session_id.as_ref();
        let Some(stopped) = own.or_else(|| self.find(parent?, event)).cloned() else {
            return false;
        };
        if stopped.shows_new_activity(event) {
            self.forget(&stopped, event);
            return false;
        }
        // A sub-agent that was not known yet. Its own sub-agents name only it.
        if own.is_none() && self.0.len() < MAX_STOPPED {
            self.0.push_back(Stopped { session_id: event.session_id.clone(), ..stopped });
        }
        true
    }

    fn find(&self, session_id: &str, event: &AgentEvent) -> Option<&Stopped> {
        self.0
            .iter()
            .find(|stopped| stopped.session_id == session_id && stopped.host_id == event.host_id)
    }

    /// Sub-agents of Claude Code run in its process, so they all go on together. Each of the
    /// others has its own log, which can still look busy.
    fn forget(&mut self, stopped: &Stopped, event: &AgentEvent) {
        if stopped.agent_kind == AgentKind::ClaudeCode {
            self.0.retain(|other| other.terminal_id != stopped.terminal_id);
        } else {
            self.0.retain(|other| {
                other.session_id != event.session_id || other.host_id != event.host_id
            });
        }
    }

    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.0.len()
    }
}
