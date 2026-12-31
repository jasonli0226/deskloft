//! Compares a session file with its desk and corrects the desk.

use std::collections::BTreeMap;

use chrono::{DateTime, Utc};
use uuid::Uuid;

use super::{SessionFile, Status};
use crate::model::{
    ActivityState, AgentEvent, AgentKind, AgentSession, EventKind, EventPayload,
};
use crate::state::LabStore;

impl AgentEvent {
    pub(super) fn from_session_file(
        file: &SessionFile,
        host_id: &str,
        git_branch: Option<String>,
        now: DateTime<Utc>,
    ) -> Self {
        let (kind, state) = match file.status {
            Status::Idle => (EventKind::StateChange, Some(ActivityState::Idle)),
            Status::Busy => (EventKind::StateChange, Some(ActivityState::Thinking)),
            Status::Waiting => (EventKind::ApprovalRequested, None),
        };
        Self {
            event_id: Uuid::new_v4().to_string(),
            session_id: file.session_id.clone(),
            host_id: host_id.to_string(),
            agent_kind: AgentKind::ClaudeCode,
            timestamp: now,
            kind,
            payload: EventPayload {
                state,
                git_branch,
                pid: Some(file.pid),
                workspace_path: Some(file.cwd.display().to_string()),
                ..Default::default()
            },
        }
    }
}

impl LabStore {
    /// Whether the desk of the session is missing or shows something else than `file`.
    /// A missing one only counts if the status is new, because the user may have dismissed it.
    pub(super) async fn differs_from(
        &self,
        file: &SessionFile,
        host_id: &str,
        is_new_status: bool,
    ) -> bool {
        let sessions = self.sessions.read().await;
        // Launched agents have a desk already, and only their hooks can prove who they are.
        !self.is_launched_process(file.pid) && differs(&sessions, file, host_id, is_new_status)
    }

    /// Applies `event`, made from `file`, unless a hook has corrected the desk by now.
    pub(super) async fn correct(
        &self,
        file: &SessionFile,
        mut event: AgentEvent,
        is_new_status: bool,
    ) {
        let mut sessions = self.sessions.write().await;
        if self.is_launched_process(file.pid)
            || !differs(&sessions, file, &event.host_id, is_new_status)
        {
            return;
        }
        if let Some(session) = sessions.get(&file.session_id) {
            // The file does not name the tool, but the last hook may have.
            if event.kind == EventKind::ApprovalRequested {
                event.payload.tool_name = session.active_tool.clone();
                event.payload.target = session.active_target.clone();
            }
        }
        let event = self.redacted(&event);
        self.apply_all(&mut sessions, std::slice::from_ref(&event));
    }
}

fn differs(
    sessions: &BTreeMap<String, AgentSession>,
    file: &SessionFile,
    host_id: &str,
    is_new_status: bool,
) -> bool {
    use ActivityState::{Error, Idle, Offline, WaitingApproval};

    let Some(session) = sessions.get(&file.session_id) else {
        return is_new_status;
    };
    if session.host_id != host_id || session.terminal_id.is_some() {
        return false;
    }
    // A hook that came after the change knows more.
    let is_outdated = session.last_event_at < file.status_updated_at;
    match file.status {
        // Its sub-agent asks, and has a desk of its own.
        Status::Waiting if has_waiting_child(sessions, &file.session_id) => false,
        // Hooks of parallel calls can follow the lost one, so their time says nothing.
        Status::Waiting => session.state != WaitingApproval,
        Status::Busy => is_outdated && matches!(session.state, Idle | Offline | WaitingApproval),
        Status::Idle => is_outdated && !matches!(session.state, Idle | Error),
    }
}

fn has_waiting_child(sessions: &BTreeMap<String, AgentSession>, parent: &str) -> bool {
    sessions.values().any(|session| {
        session.parent_session_id.as_deref() == Some(parent)
            && session.state == ActivityState::WaitingApproval
    })
}
