//! Old approvals of agents that may be gone. Without a process to check, the hub cannot tell a
//! long wait from an agent that was killed, so it marks the approval and never hides it.

use std::collections::{BTreeMap, HashSet};

use chrono::{DateTime, Duration, Utc};

use crate::model::{ActivityState, AgentSession};
use crate::state::LocalProcesses;
use crate::terminal::TerminalStatus;

/// Measured from the last event. Log adapters send heartbeats for up to 15 minutes before that.
const UNCONFIRMED_AFTER: Duration = Duration::minutes(15);

/// Brings the marks up to date and returns the sessions whose mark changed.
pub fn mark_approvals(
    sessions: &mut BTreeMap<String, AgentSession>,
    now: DateTime<Utc>,
    local: Option<&LocalProcesses>,
) -> Vec<AgentSession> {
    let running: HashSet<String> = sessions
        .values()
        .filter(|session| is_running(session, local))
        .map(|session| session.session_id.clone())
        .collect();
    let mut changed = Vec::new();
    for session in sessions.values_mut() {
        // The processes could not be listed this time, so there is no news about this one.
        if session.state != ActivityState::WaitingApproval
            || (local.is_none() && session.pid.is_some())
        {
            continue;
        }
        // Sub-agents run in the process of their parent.
        let is_running = running.contains(&session.session_id)
            || session.parent_session_id.as_ref().is_some_and(|parent| running.contains(parent));
        let is_old = now.signed_duration_since(session.heard_at) >= UNCONFIRMED_AFTER;
        let Some(approval) = &mut session.approval else { continue };
        let unconfirmed = is_old && !is_running;
        if approval.unconfirmed != unconfirmed {
            approval.unconfirmed = unconfirmed;
            changed.push(session.clone());
        }
    }
    changed
}

fn is_running(session: &AgentSession, local: Option<&LocalProcesses>) -> bool {
    session.terminal_status == Some(TerminalStatus::Running)
        || local.and_then(|processes| processes.is_alive(session)) == Some(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{AgentEvent, AgentKind, EventKind, EventPayload, ServerMessage};
    use crate::state::LabStore;

    const PID: u32 = 42;

    fn event(session_id: &str, kind: EventKind, payload: EventPayload) -> AgentEvent {
        AgentEvent {
            event_id: uuid::Uuid::new_v4().to_string(),
            session_id: session_id.into(),
            host_id: "dev".into(),
            agent_kind: AgentKind::Codex,
            timestamp: Utc::now(),
            kind,
            payload,
        }
    }

    fn request(session_id: &str, pid: Option<u32>, parent: Option<&str>) -> AgentEvent {
        let parent_session_id = parent.map(str::to_string);
        let payload = EventPayload { pid, parent_session_id, ..Default::default() };
        event(session_id, EventKind::ApprovalRequested, payload)
    }

    fn processes(host_id: &str) -> LocalProcesses {
        LocalProcesses { host_id: host_id.into(), live: HashSet::from([PID]) }
    }

    async fn is_marked(store: &LabStore, session_id: &str) -> bool {
        let sessions = store.snapshot().await;
        let session = sessions.iter().find(|s| s.session_id == session_id).unwrap();
        assert_eq!(session.state, ActivityState::WaitingApproval, "never hidden");
        session.approval.as_ref().unwrap().unconfirmed
    }

    #[tokio::test]
    async fn an_old_approval_without_a_process_is_marked_until_the_next_event() {
        let store = LabStore::new(false);
        store.ingest(request("s1", None, None)).await;
        let now = Utc::now();
        store.sweep_stale(now + Duration::minutes(14), Some(&processes("dev"))).await;
        assert!(!is_marked(&store, "s1").await);

        let mut updates = store.subscribe();
        for age in [Duration::minutes(16), Duration::days(3)] {
            store.sweep_stale(now + age, Some(&processes("dev"))).await;
            assert!(is_marked(&store, "s1").await, "{age}");
        }
        assert!(matches!(updates.try_recv(), Ok(ServerMessage::SessionUpsert { .. })));
        assert!(updates.try_recv().is_err(), "sent once");

        store.ingest(event("s1", EventKind::StateChange, EventPayload::default())).await;
        assert!(!is_marked(&store, "s1").await);
    }

    #[tokio::test]
    async fn a_running_process_confirms_the_approval() {
        for (host, pid, marked) in
            [("dev", Some(PID), false), ("other", Some(PID), true), ("dev", None, true)]
        {
            let store = LabStore::new(false);
            store.ingest(request("s1", pid, None)).await;
            let later = Utc::now() + Duration::hours(1);
            store.sweep_stale(later, Some(&processes(host))).await;
            assert_eq!(is_marked(&store, "s1").await, marked, "{host} {pid:?}");
            // Without a list of processes, nothing new is known about the PID.
            store.sweep_stale(later, None).await;
            assert_eq!(is_marked(&store, "s1").await, marked, "{host} {pid:?}");
        }
    }

    #[tokio::test]
    async fn the_process_of_the_parent_confirms_a_sub_agent() {
        for (pid, marked) in [(Some(PID), false), (None, true)] {
            let store = LabStore::new(false);
            store.ingest(request("s1", pid, None)).await;
            store.ingest(request("s1:a1", None, Some("s1"))).await;
            let later = Utc::now() + Duration::hours(1);
            store.sweep_stale(later, Some(&processes("dev"))).await;
            assert_eq!(is_marked(&store, "s1:a1").await, marked, "{pid:?}");
        }
    }
}
