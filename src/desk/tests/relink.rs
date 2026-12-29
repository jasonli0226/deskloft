//! Which events of a running Claude Code agent move the link to another session.

use super::claude_link::{assert_ended, assert_linked, claude, end, hook, start, stop, tool};
use super::*;
use crate::desk::matching::LATE_EVENT_MARGIN;

fn at(mut event: AgentEvent, timestamp: DateTime<Utc>) -> AgentEvent {
    event.timestamp = timestamp;
    event
}

fn prompt(session_id: &str) -> AgentEvent {
    let mut event = hook(session_id, EventKind::StateChange, Some(PID));
    event.payload.state = Some(ActivityState::Thinking);
    event
}

/// `new` has replaced `old` at the returned time, a while ago.
async fn replaced(launched: &Terminal) -> (LabStore, DateTime<Utc>) {
    let store = store_with(launched).await;
    let linked_at = Utc::now() - Duration::minutes(1);
    store.ingest(at(start("old"), linked_at - Duration::minutes(1))).await;
    store.ingest(at(start("new"), linked_at)).await;
    assert_eq!(desks_of(&store, launched).await, ["new"]);
    (store, linked_at)
}

#[tokio::test]
async fn the_next_prompt_makes_up_for_a_lost_start() {
    let launched = claude();
    let (store, _) = replaced(&launched).await;

    assert_linked(&store.ingest(prompt("old")).await.unwrap(), &launched);

    assert_ended(&session(&store, "new").await);
    let mut approval = tool("old");
    approval.kind = EventKind::ApprovalRequested;
    assert_eq!(store.ingest(approval).await.unwrap().state, ActivityState::WaitingApproval);
}

#[tokio::test]
async fn only_clearly_later_events_take_the_link() {
    for (after, takes_link) in [
        (Duration::zero(), false),
        (LATE_EVENT_MARGIN, false),
        (LATE_EVENT_MARGIN + Duration::milliseconds(1), true),
    ] {
        for event in [prompt("old"), stop("old")] {
            let launched = claude();
            let (store, linked_at) = replaced(&launched).await;
            let desk = store.ingest(at(event, linked_at + after)).await.unwrap();
            if takes_link {
                assert_linked(&desk, &launched);
            } else {
                assert_ended(&desk);
                assert_eq!(desks_of(&store, &launched).await, ["new"], "{after}");
            }
        }
    }
}

#[tokio::test]
async fn some_later_events_never_take_the_link() {
    let mut remote = prompt("old");
    remote.host_id = "another-host".into();
    // Sub-agents can outlive the session that started them.
    let spawn = hook("old", EventKind::SubagentSpawn, Some(PID));
    let finished = hook("old", EventKind::SubagentEnd, Some(PID));
    for event in [remote, spawn, finished, end("old"), tool("old")] {
        let launched = claude();
        let (store, _) = replaced(&launched).await;
        store.ingest(event.clone()).await;
        assert_eq!(desks_of(&store, &launched).await, ["new"], "{event:?}");
    }
}

#[tokio::test]
async fn a_link_from_the_future_does_not_block_the_next_one() {
    let launched = claude();
    let store = store_with(&launched).await;
    store.ingest(at(start("old"), Utc::now() + Duration::hours(1))).await;

    assert_linked(&store.ingest(start("new")).await.unwrap(), &launched);
    assert_ended(&session(&store, "old").await);

    // Such a time is no proof of a later event either.
    store.ingest(at(stop("old"), Utc::now() + Duration::hours(1))).await;
    assert_eq!(desks_of(&store, &launched).await, ["new"]);
}
