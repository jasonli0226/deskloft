//! Events that arrive after the terminal was removed. `jas::tests` has the same with a real log.

use super::claude_link::{claude, end, hook, start, stop, tool, OTHER_PID};
use super::log_link::{launch, logged};
use super::*;
use crate::desk::matching::AFTER_END_MARGIN;
use crate::desk::stopped::MAX_STOPPED;

const STATUSES: [TerminalStatus; 3] = [Running, Exited, Lost];
const FOLLOWED: [AgentKind; 4] =
    [AgentKind::Codex, AgentKind::Jas, AgentKind::Antigravity, AgentKind::PiAgent];

fn child_of(parent: &str, mut event: AgentEvent) -> AgentEvent {
    event.payload.parent_session_id = Some(parent.into());
    event
}

/// Links `s1` to a terminal and gives it the sub-agent `known`. Then removes the terminal,
/// which had `status` at that time.
async fn removed(launched: &Terminal, first: AgentEvent, status: TerminalStatus) -> LabStore {
    let store = store_with(launched).await;
    store.ingest(first.clone()).await;
    assert_eq!(desks_of(&store, launched).await, ["s1"]);
    let child = AgentEvent { session_id: "known".into(), event_id: "known".into(), ..first };
    store.ingest(child_of("s1", child)).await;
    store.sync_terminals(&[with_status(launched, status)]).await;
    store.sync_terminals(&[]).await;
    assert!(session_ids(&store).await.is_empty());
    store
}

async fn assert_ignored(store: &LabStore, events: impl IntoIterator<Item = AgentEvent>) {
    let before = store.snapshot().await;
    let mut rx = store.subscribe();
    for event in events {
        assert_eq!(store.ingest(event.clone()).await, None, "{event:?}");
    }
    assert!(received(&mut rx).is_empty());
    assert_eq!(store.snapshot().await, before);
}

async fn removed_claude(status: TerminalStatus) -> LabStore {
    removed(&claude(), start("s1"), status).await
}

async fn removed_log(kind: AgentKind, status: TerminalStatus) -> (LabStore, Terminal) {
    let mut launched = launch(kind);
    launched.meta.agent_session_id = Some("s1".into());
    let store = removed(&launched, logged(&launched, "s1", 1), status).await;
    (store, launched)
}

/// `None` is a heartbeat or a guess.
fn activity(terminal: &Terminal, session_id: &str, after: Option<Duration>) -> AgentEvent {
    let mut event = logged(terminal, session_id, 1);
    event.payload.logged_at = after.map(|after| Utc::now() + after);
    event
}

#[tokio::test]
async fn late_hooks_of_a_removed_claude_are_ignored() {
    for status in STATUSES {
        let store = removed_claude(status).await;
        assert_ignored(&store, [stop("s1"), tool("s1"), start("s1"), end("s1")]).await;
    }
}

#[tokio::test]
async fn a_removed_claude_resumed_elsewhere_appears_at_once() {
    for status in STATUSES {
        let store = removed_claude(status).await;
        assert_ignored(&store, [tool("s1")]).await;

        let resumed = store.ingest(hook("s1", EventKind::SessionStart, Some(OTHER_PID))).await;

        let resumed = resumed.unwrap();
        assert_eq!((resumed.pid, resumed.terminal_id), (Some(OTHER_PID), None));
        assert_eq!(resumed.control_mode, ControlMode::Readonly);
        // An ordinary session, also for hooks without a PID and for its sub-agents.
        assert_eq!(store.ingest(tool("s1")).await.unwrap().active_tool.as_deref(), Some("Bash"));
        assert!(store.ingest(child_of("s1", tool("known"))).await.is_some());
        store.remove_session("s1").await;
        assert!(store.ingest(tool("s1")).await.is_some());
    }
}

#[tokio::test]
async fn a_removed_claude_can_be_resumed_in_a_new_launch() {
    let store = removed_claude(Running).await;
    let mut next = claude();
    next.pid = Some(OTHER_PID);
    store.sync_terminals(std::slice::from_ref(&next)).await;
    store.ingest(hook("s1", EventKind::SessionStart, next.pid)).await;
    assert_eq!(desks_of(&store, &next).await, ["s1"]);

    // Now the second process is the stopped one.
    store.sync_terminals(&[]).await;
    assert_ignored(&store, [hook("s1", EventKind::StateChange, next.pid)]).await;
    assert!(store.ingest(start("s1")).await.is_some());
}

#[tokio::test]
async fn a_removed_claude_returns_on_a_clearly_later_hook_without_a_pid() {
    for status in STATUSES {
        let store = removed_claude(status).await;
        let approval_at = |after: Duration| {
            let mut event = hook("s1", EventKind::ApprovalRequested, None);
            event.timestamp = Utc::now() + after;
            event
        };
        let within = AFTER_END_MARGIN - Duration::seconds(1);
        let beyond = AFTER_END_MARGIN + Duration::seconds(1);
        let mut same_pid_later = hook("s1", EventKind::ApprovalRequested, Some(PID));
        same_pid_later.timestamp = Utc::now() + beyond;
        let mut end_later = hook("s1", EventKind::SessionEnd, None);
        end_later.timestamp = Utc::now() + beyond;
        assert_ignored(&store, [approval_at(within), same_pid_later, end_later]).await;

        let resumed = store.ingest(approval_at(beyond)).await.unwrap();

        assert_eq!(resumed.state, ActivityState::WaitingApproval);
        assert_eq!((resumed.pid, resumed.terminal_id), (None, None));
        assert_eq!(resumed.control_mode, ControlMode::Readonly);
        assert!(store.ingest(child_of("s1", tool("known"))).await.is_some());
    }
}

#[tokio::test]
async fn late_events_of_sub_agents_are_ignored() {
    for status in STATUSES {
        let store = removed_claude(status).await;
        let nested = child_of("unseen", tool("nested"));
        let late = [tool("known"), child_of("s1", stop("known")), child_of("s1", tool("unseen"))];
        assert_ignored(&store, late.into_iter().chain([nested, tool("unseen")])).await;

        let (store, launched) = removed_log(AgentKind::Codex, status).await;
        let beat = |id| activity(&launched, id, None);
        let late = [beat("known"), child_of("s1", beat("unseen")), beat("unseen")];
        assert_ignored(&store, late).await;
    }
}

#[tokio::test]
async fn a_removed_log_agent_returns_only_with_clearly_later_lines() {
    for kind in FOLLOWED {
        for status in STATUSES {
            let (store, launched) = removed_log(kind, status).await;
            let mut guess = activity(&launched, "s1", None);
            guess.kind = EventKind::ApprovalRequested;
            guess.timestamp += Duration::hours(1);
            let mut heartbeat = guess.clone();
            heartbeat.kind = EventKind::StateChange;
            heartbeat.payload.state = None;
            let within = AFTER_END_MARGIN - Duration::seconds(1);
            let early = activity(&launched, "s1", Some(within));
            assert_ignored(&store, [guess, heartbeat.clone(), early]).await;

            let beyond = AFTER_END_MARGIN + Duration::seconds(1);
            let resumed = store.ingest(activity(&launched, "s1", Some(beyond))).await.unwrap();

            assert_eq!((resumed.terminal_id, resumed.pid), (None, None));
            assert_eq!(resumed.control_mode, ControlMode::Readonly);
            let session = store.ingest(heartbeat.clone()).await.unwrap();
            assert_eq!(session.last_event_at, heartbeat.timestamp);
        }
    }
}

#[tokio::test]
async fn sessions_of_a_log_agent_return_one_by_one() {
    let (store, launched) = removed_log(AgentKind::Codex, Running).await;
    let beyond = Some(AFTER_END_MARGIN * 2);
    let beat = |id| activity(&launched, id, None);

    assert!(store.ingest(child_of("s1", activity(&launched, "known", beyond))).await.is_some());
    let later = child_of("s1", beat("known"));
    let child = store.ingest(later.clone()).await.unwrap();
    assert_eq!(child.last_event_at, later.timestamp, "its heartbeats count again");
    assert_ignored(&store, [beat("s1")]).await;

    let (store, _) = removed_log(AgentKind::Codex, Running).await;
    assert!(store.ingest(activity(&launched, "s1", beyond)).await.is_some());
    assert_ignored(&store, [beat("known")]).await;
}

#[tokio::test]
async fn a_session_that_left_the_terminal_earlier_is_not_affected() {
    let launched = claude();
    let store = store_with(&launched).await;
    store.ingest(start("s1")).await;
    let ended = with_status(&launched, Exited);
    store.sync_terminals(std::slice::from_ref(&ended)).await;
    store.ingest(hook("s1", EventKind::SessionStart, Some(OTHER_PID))).await;
    store.sync_terminals(std::slice::from_ref(&ended)).await;

    store.sync_terminals(&[]).await;

    assert_eq!(session_ids(&store).await, ["s1"]);
    assert!(store.ingest(tool("s1")).await.is_some());
    store.remove_session("s1").await;
    assert!(store.ingest(tool("s1")).await.is_some());
}

#[tokio::test]
async fn the_same_session_id_on_another_host_is_another_session() {
    let store = removed_claude(Running).await;
    let mut remote = tool("s1");
    remote.host_id = "another-host".into();
    assert_eq!(store.ingest(remote).await.unwrap().host_id, "another-host");
    assert_ignored_beside_remote(&store).await;
}

async fn assert_ignored_beside_remote(store: &LabStore) {
    let before = store.snapshot().await;
    store.ingest(stop("s1")).await;
    assert_eq!(store.snapshot().await, before);
}

#[tokio::test]
async fn the_number_of_remembered_sessions_is_limited() {
    let store = removed_claude(Running).await;
    let unseen = (0..MAX_STOPPED).map(|index| child_of("s1", tool(&format!("c{index}"))));
    assert_ignored(&store, unseen).await;
    assert!(store.stopped.lock().unwrap().len() <= MAX_STOPPED);
    // New sub-agents do not push out what they belong to.
    assert_ignored(&store, [tool("s1"), child_of("s1", tool("one-more"))]).await;

    for index in 0..=MAX_STOPPED {
        let launched = claude();
        store.sync_terminals(std::slice::from_ref(&launched)).await;
        let id = format!("next{index}");
        // The PID belongs to the terminal of this round.
        store.ingest(start(&id)).await;
        assert_eq!(desks_of(&store, &launched).await, [id]);
        store.sync_terminals(&[]).await;
    }
    assert_eq!(store.stopped.lock().unwrap().len(), MAX_STOPPED);
    assert_ignored(&store, [tool(&format!("next{MAX_STOPPED}"))]).await;
    // The oldest ones are forgotten.
    assert!(store.ingest(tool("s1")).await.is_some());
}
