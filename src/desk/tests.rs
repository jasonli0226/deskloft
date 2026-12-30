//! The desk rules. Nothing here starts tmux; see `control::tests::desks` for whole launches.

use std::collections::HashSet;
use std::path::Path;

use chrono::{DateTime, Duration, Utc};
use tokio::sync::broadcast;
use uuid::Uuid;

use super::*;
use crate::demo::spawn_demo_simulator;
use crate::hook::host_name;
use crate::model::{
    ActivityState, AgentEvent, AgentKind, AgentSession, ControlMode, EventKind, EventPayload,
    ServerMessage,
};
use crate::state::{Dismissal, LocalProcesses, MAX_SESSIONS};
use crate::terminal::tests::{forget, insert, terminal};
use crate::terminal::tmux::Tmux;
use crate::terminal::TerminalStatus::{self, Exited, Lost, Running};

mod claude_link;
mod launch_key;
mod lifetime;
mod log_link;
mod ordering;
mod pending;
mod relink;
mod release;
mod stopped;
mod store_lock;

const PID: u32 = 4242;

fn running() -> Terminal {
    terminal(Running, Some(PID))
}

fn with_status(terminal: &Terminal, status: TerminalStatus) -> Terminal {
    let pid = (status == Running).then_some(PID);
    Terminal { status, pid, ..terminal.clone() }
}

fn desk_id(terminal: &Terminal) -> String {
    format!("launch:{}", terminal.meta.terminal_id)
}

fn event(session_id: &str, kind: EventKind, timestamp: DateTime<Utc>) -> AgentEvent {
    AgentEvent {
        event_id: Uuid::new_v4().to_string(),
        session_id: session_id.into(),
        host_id: host_name(),
        agent_kind: AgentKind::Jas,
        timestamp,
        kind,
        payload: EventPayload::default(),
    }
}

fn child_event(session_id: &str, parent: &str) -> AgentEvent {
    let mut event = event(session_id, EventKind::SessionStart, Utc::now());
    event.payload.parent_session_id = Some(parent.into());
    event
}

async fn session(store: &LabStore, session_id: &str) -> AgentSession {
    let found = store.snapshot().await.into_iter().find(|s| s.session_id == session_id);
    found.unwrap_or_else(|| panic!("no session {session_id}"))
}

async fn session_ids(store: &LabStore) -> Vec<String> {
    store.snapshot().await.into_iter().map(|s| s.session_id).collect()
}

/// A store with the desk of one terminal.
async fn store_with(terminal: &Terminal) -> LabStore {
    let store = LabStore::with_lan(false, false);
    store.sync_terminals(std::slice::from_ref(terminal)).await;
    store
}

/// Makes a telemetry session the desk of `terminal`, like the link between the two does.
async fn link(store: &LabStore, session_id: &str, terminal: &Terminal) {
    let mut sessions = store.sessions.write().await;
    sessions.remove(&desk_id(terminal));
    let session = sessions.get_mut(session_id).unwrap();
    session.terminal_id = Some(terminal.meta.terminal_id.to_string());
    session.terminal_status = Some(terminal.status);
}

fn received(rx: &mut broadcast::Receiver<ServerMessage>) -> Vec<ServerMessage> {
    std::iter::from_fn(|| rx.try_recv().ok()).collect()
}

/// The sessions that have `terminal`.
async fn desks_of(store: &LabStore, terminal: &Terminal) -> Vec<String> {
    let id = Some(terminal.meta.terminal_id.to_string());
    let sessions = store.snapshot().await;
    sessions.into_iter().filter(|s| s.terminal_id == id).map(|s| s.session_id).collect()
}

fn removed_ids(messages: &[ServerMessage]) -> Vec<&str> {
    let ids = messages.iter().map(|message| match message {
        ServerMessage::SessionRemoved { session_id } => session_id.as_str(),
        other => panic!("expected only removals, got {other:?}"),
    });
    ids.collect()
}

#[tokio::test]
async fn a_running_terminal_gets_a_complete_desk() {
    let dir = std::env::temp_dir().join(format!("deskloft-{}", Uuid::new_v4()));
    std::fs::create_dir_all(dir.join(".git")).unwrap();
    std::fs::write(dir.join(".git/HEAD"), "ref: refs/heads/feat/desk\n").unwrap();
    let mut launched = running();
    launched.meta.workspace = dir.clone();
    launched.meta.launched_at = Utc::now() - Duration::minutes(3);

    let store = store_with(&launched).await;
    std::fs::remove_dir_all(&dir).unwrap();

    let desk = session(&store, &desk_id(&launched)).await;
    assert_eq!(desk.agent_kind, AgentKind::Jas);
    assert_eq!(desk.display_name, "jas");
    assert_eq!(desk.host_id, host_name());
    assert_eq!(desk.control_mode, ControlMode::Tmux);
    assert_eq!(desk.state, ActivityState::Idle);
    assert_eq!(desk.pid, Some(PID));
    assert_eq!(desk.workspace_path, dir.to_str().unwrap());
    assert_eq!(desk.git_branch.as_deref(), Some("feat/desk"));
    assert_eq!(desk.started_at, launched.meta.launched_at);
    assert_eq!(desk.last_event_at, launched.meta.launched_at);
    assert_eq!(desk.terminal_id, Some(launched.meta.terminal_id.to_string()));
    assert_eq!(desk.terminal_status, Some(Running));
}

#[tokio::test]
async fn desk_folders_are_redacted() {
    let mut launched = running();
    let home = std::env::var("HOME").unwrap();
    launched.meta.workspace = Path::new(&home).join("api_key=abcdef1234567890");

    let store = store_with(&launched).await;

    let folder = session(&store, &desk_id(&launched)).await.workspace_path;
    assert!(folder.starts_with("~/"), "{folder}");
    assert!(!folder.contains("abcdef1234567890"), "{folder}");
}

#[tokio::test]
async fn desk_json_has_terminal_fields_only_for_launched_agents() {
    let mut launched = running();
    let store = store_with(&launched).await;
    for (status, expected) in [(Running, "running"), (Exited, "exited"), (Lost, "lost")] {
        launched = with_status(&launched, status);
        store.sync_terminals(std::slice::from_ref(&launched)).await;
        let desk = session(&store, &desk_id(&launched)).await;
        let json = serde_json::to_value(desk).unwrap();
        assert_eq!(json["terminalId"], launched.meta.terminal_id.to_string());
        assert_eq!(json["terminalStatus"], expected);
    }

    store.ingest(event("s1", EventKind::SessionStart, Utc::now())).await;
    let json = serde_json::to_value(session(&store, "s1").await).unwrap();
    assert!(json.get("terminalId").is_none());
    assert!(json.get("terminalStatus").is_none());
}

#[tokio::test]
async fn sync_without_changes_broadcasts_nothing() {
    let terminals = [running(), terminal(Exited, None), terminal(Lost, None)];
    let store = LabStore::with_lan(false, false);
    let mut rx = store.subscribe();
    store.sync_terminals(&terminals).await;
    assert_eq!(received(&mut rx).len(), 3);

    store.sync_terminals(&terminals).await;
    assert!(received(&mut rx).is_empty());

    let changed = with_status(&terminals[0], Exited);
    store.sync_terminals(&[changed, terminals[1].clone(), terminals[2].clone()]).await;
    let messages = received(&mut rx);
    assert!(
        matches!(&messages[..], [ServerMessage::SessionUpsert { session }]
            if session.session_id == desk_id(&terminals[0])),
        "{messages:?}"
    );
}

#[tokio::test]
async fn a_linked_session_is_the_only_desk_of_its_terminal() {
    let launched = running();
    let store = store_with(&launched).await;
    for session_id in ["s1", "s2"] {
        store.ingest(event(session_id, EventKind::SessionStart, Utc::now())).await;
        link(&store, session_id, &launched).await;
        store.sync_terminals(std::slice::from_ref(&launched)).await;

        assert_eq!(session_ids(&store).await, [session_id]);
        let desk = session(&store, session_id).await;
        assert_eq!((desk.pid, desk.control_mode), (Some(PID), ControlMode::Tmux));
        // The link moves on to the next session.
        store.sessions.write().await.remove(session_id);
    }

    store.ingest(event("s3", EventKind::SessionStart, Utc::now())).await;
    link(&store, "s3", &launched).await;
    store.sync_terminals(&[with_status(&launched, Exited)]).await;
    assert_eq!(session(&store, "s3").await.state, ActivityState::Offline);
    store.sync_terminals(&[]).await;
    assert!(session_ids(&store).await.is_empty());
}

#[tokio::test]
async fn removing_a_terminal_removes_its_desk_and_sub_agents() {
    let (gone, kept) = (running(), running());
    let store = LabStore::with_lan(false, false);
    store.sync_terminals(&[gone.clone(), kept.clone()]).await;
    let (gone_id, kept_id) = (desk_id(&gone), desk_id(&kept));
    for (child, parent) in
        [("a-nested", "z-child"), ("z-child", &*gone_id), ("other", &*kept_id), ("orphan", "x")]
    {
        store.ingest(child_event(child, parent)).await;
    }
    let mut rx = store.subscribe();

    store.sync_terminals(std::slice::from_ref(&kept)).await;

    let messages = received(&mut rx);
    let mut removed = removed_ids(&messages);
    removed.sort_unstable();
    assert_eq!(removed, ["a-nested", gone_id.as_str(), "z-child"]);
    assert_eq!(session_ids(&store).await, [kept_id.as_str(), "orphan", "other"]);
}

#[tokio::test]
async fn only_sub_agent_desks_can_be_dismissed() {
    let launched = running();
    let id = desk_id(&launched);
    let store = store_with(&launched).await;
    store.ingest(child_event("child", &id)).await;
    let mut rx = store.subscribe();

    assert_eq!(store.remove_session(&id).await, Dismissal::HasTerminal);
    assert!(received(&mut rx).is_empty());
    assert_eq!(store.remove_session("child").await, Dismissal::Removed);
    assert_eq!(session_ids(&store).await, [id]);
}

#[tokio::test]
async fn demo_keeps_its_control_modes() {
    let store = LabStore::with_lan(true, false);
    let mut rx = store.subscribe();
    spawn_demo_simulator(store.clone());
    // The four desks, and the first step of the first script.
    for _ in 0..5 {
        rx.recv().await.unwrap();
    }
    store.sync_terminals(&[]).await;

    let sessions = store.snapshot().await;
    let modes: Vec<_> = sessions.iter().map(|s| (s.session_id.as_str(), s.control_mode)).collect();
    let expected = [
        ("demo-antigravity-1", ControlMode::Rpc),
        ("demo-claude-1", ControlMode::Pty),
        ("demo-codex-1", ControlMode::Tmux),
        ("demo-pi-1", ControlMode::Pty),
    ];
    assert_eq!(modes, expected);
}
