//! Launched Claude Code agents prove their events with the key of their launch.

use super::claude_link::{assert_linked, claude, hook, start, stop, tool, OTHER_PID};
use super::*;
use crate::launch_key::LaunchKey;

/// A terminal whose agent has a key.
fn keyed() -> (Terminal, LaunchKey) {
    let key = LaunchKey::generate();
    let mut terminal = claude();
    terminal.meta.key_hash = Some(key.hash());
    (terminal, key)
}

fn proven(mut event: AgentEvent, key: &LaunchKey) -> AgentEvent {
    event.payload.launch_proof = Some(key.hash());
    event
}

fn approval(session_id: &str) -> AgentEvent {
    let mut event = hook(session_id, EventKind::ApprovalRequested, None);
    event.payload.tool_name = Some("Bash".into());
    event
}

#[tokio::test]
async fn a_forged_pid_does_not_take_the_desk() {
    let (launched, key) = keyed();
    let store = store_with(&launched).await;
    let other_key = LaunchKey::generate();

    for forged in [start("evil"), proven(start("evil"), &other_key)] {
        assert_eq!(store.ingest(forged).await.unwrap().terminal_id, None);
        assert_eq!(desks_of(&store, &launched).await, [desk_id(&launched)]);
    }

    assert_linked(&store.ingest(proven(start("real"), &key)).await.unwrap(), &launched);
    store.ingest(start("evil")).await;
    let mut later = stop("evil");
    later.timestamp += Duration::minutes(1);
    store.ingest(later).await;
    assert_linked(&session(&store, "real").await, &launched);
}

#[tokio::test]
async fn events_without_the_key_do_not_change_a_linked_session() {
    let (launched, key) = keyed();
    let store = store_with(&launched).await;
    store.ingest(proven(start("real"), &key)).await;
    store.ingest(proven(approval("real"), &key)).await;
    let before = session(&store, "real").await;
    let mut other_kind = stop("real");
    other_kind.agent_kind = AgentKind::Codex;
    let mut other_host = stop("real");
    other_host.host_id = "elsewhere".into();
    let mut other_process = start("real");
    other_process.payload.pid = Some(OTHER_PID);
    let mut rx = store.subscribe();

    for forged in [
        stop("real"),
        tool("real"),
        other_kind,
        other_host,
        other_process,
        proven(stop("real"), &LaunchKey::generate()),
    ] {
        store.ingest(forged).await;
    }

    assert_eq!(session(&store, "real").await, before);
    assert_eq!(before.state, ActivityState::WaitingApproval);
    assert!(received(&mut rx).is_empty());
    let next = store.ingest(proven(tool("real"), &key)).await.unwrap();
    assert_ne!(next.state, ActivityState::WaitingApproval);
}

#[tokio::test]
async fn the_launch_desk_cannot_be_changed_from_outside() {
    let (launched, _) = keyed();
    let store = store_with(&launched).await;
    let before = session(&store, &desk_id(&launched)).await;

    store.ingest(approval(&desk_id(&launched))).await;

    assert_eq!(session(&store, &desk_id(&launched)).await, before);
}

#[tokio::test]
async fn sub_agents_need_the_key_too() {
    let (launched, key) = keyed();
    let store = store_with(&launched).await;
    store.ingest(proven(start("real"), &key)).await;
    let child = |id: &str, parent: &str| {
        let mut event = approval(id);
        event.payload.parent_session_id = Some(parent.into());
        event
    };
    store.ingest(proven(child("real:a", "real"), &key)).await;
    store.ingest(proven(child("real:a:b", "real:a"), &key)).await;
    let before = store.snapshot().await;

    // Also without naming the parent.
    for forged in [child("x", "real"), child("y", "real:a:b"), stop("real:a"), stop("real:a:b")] {
        store.ingest(forged).await;
    }

    assert_eq!(store.snapshot().await, before);
}

#[tokio::test]
async fn others_can_go_on_with_the_session_after_the_agent_has_ended() {
    for status in [Exited, Lost] {
        let (launched, key) = keyed();
        let store = store_with(&launched).await;
        store.ingest(proven(start("s1"), &key)).await;
        store.sync_terminals(&[with_status(&launched, status)]).await;

        let resumed = hook("s1", EventKind::SessionStart, Some(OTHER_PID));
        let resumed = store.ingest(resumed).await.unwrap();

        assert_eq!((resumed.terminal_id, resumed.pid), (None, Some(OTHER_PID)));
        assert_eq!(resumed.state, ActivityState::Idle);
    }
}

#[tokio::test]
async fn another_launched_agent_can_take_over_the_session() {
    let ((first, first_key), (mut second, second_key)) = (keyed(), keyed());
    second.pid = Some(OTHER_PID);
    let store = LabStore::with_lan(false, false);
    store.sync_terminals(&[first, second.clone()]).await;
    store.ingest(proven(start("s1"), &first_key)).await;

    let resumed = hook("s1", EventKind::SessionStart, Some(OTHER_PID));
    let moved = store.ingest(proven(resumed, &second_key)).await.unwrap();

    assert_linked(&moved, &second);
}

#[tokio::test]
async fn ordinary_sessions_need_no_key() {
    let (launched, key) = keyed();
    let store = store_with(&launched).await;
    store.ingest(proven(start("real"), &key)).await;

    store.ingest(hook("mine", EventKind::SessionStart, Some(OTHER_PID))).await;
    let waiting = store.ingest(approval("mine")).await.unwrap();

    assert_eq!(waiting.state, ActivityState::WaitingApproval);
    assert_eq!(waiting.terminal_id, None);
}
