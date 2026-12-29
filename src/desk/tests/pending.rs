//! A second launch while the session of the first one is not linked yet.

use super::log_link::{launch, logged};
use super::*;

const BY_FOLDER: [AgentKind; 3] = [AgentKind::Codex, AgentKind::Jas, AgentKind::Antigravity];

/// A launch of the same kind in the same folder, right now.
fn launch_after(first: &Terminal) -> Terminal {
    let mut second = launch(first.meta.agent_kind);
    second.meta.launched_at = Utc::now();
    second
}

async fn announce(store: &LabStore, terminal: &Terminal) -> super::super::pending::PendingLaunch {
    store.announce_launch(terminal.meta.agent_kind, &terminal.meta.workspace).await
}

#[tokio::test]
async fn a_session_of_a_launch_in_progress_never_gets_an_earlier_terminal() {
    for kind in BY_FOLDER {
        let first = launch(kind);
        let second = launch_after(&first);
        let store = store_with(&first).await;
        let pending = announce(&store, &second).await;

        store.ingest(logged(&second, "s2", 1)).await;
        assert_eq!(desks_of(&store, &first).await, [desk_id(&first)], "{kind:?}");

        let both = [first.clone(), second.clone()];
        store.sync_terminals(&both).await;
        drop(pending);
        // It fits both, so it stays without a terminal for good.
        store.ingest(logged(&second, "s2", 1)).await;
        for terminal in &both {
            assert_eq!(desks_of(&store, terminal).await, [desk_id(terminal)], "{kind:?}");
        }
    }
}

#[tokio::test]
async fn waiting_sessions_link_once_the_launch_is_known() {
    for kind in BY_FOLDER {
        let first = launch(kind);
        let second = launch_after(&first);
        let store = store_with(&first).await;
        let pending = announce(&store, &second).await;
        store.ingest(logged(&first, "s1", 1)).await;
        assert_eq!(desks_of(&store, &first).await, [desk_id(&first)], "{kind:?}");

        store.sync_terminals(&[first.clone(), second.clone()]).await;
        // Known, but not withdrawn yet.
        store.ingest(logged(&first, "s1", 1)).await;
        assert_eq!(desks_of(&store, &first).await, [desk_id(&first)], "{kind:?}");
        drop(pending);

        store.ingest(logged(&first, "s1", 1)).await;
        store.ingest(logged(&second, "s2", 1)).await;
        assert_eq!(desks_of(&store, &first).await, ["s1"], "{kind:?}");
        assert_eq!(desks_of(&store, &second).await, ["s2"], "{kind:?}");
    }
}

#[tokio::test]
async fn matching_goes_on_after_every_launch_has_failed() {
    let first = launch(AgentKind::Jas);
    let store = store_with(&first).await;
    let failing = [announce(&store, &first).await, announce(&store, &first).await];
    for pending in failing {
        store.ingest(logged(&first, "s1", 1)).await;
        assert_eq!(desks_of(&store, &first).await, [desk_id(&first)]);
        drop(pending);
    }
    store.ingest(logged(&first, "s1", 1)).await;
    assert_eq!(desks_of(&store, &first).await, ["s1"]);
}

#[tokio::test]
async fn other_kinds_and_folders_do_not_wait() {
    let first = launch(AgentKind::Jas);
    let store = store_with(&first).await;
    let _other_kind = store.announce_launch(AgentKind::Codex, Path::new("/work")).await;
    let _other_folder = store.announce_launch(AgentKind::Jas, Path::new("/work/sub")).await;

    store.ingest(logged(&first, "s1", 1)).await;

    assert_eq!(desks_of(&store, &first).await, ["s1"]);
}

#[tokio::test]
async fn launches_in_one_repository_wait_for_each_other() {
    let base = std::env::temp_dir().canonicalize().unwrap();
    let repo = base.join(format!("deskloft-{}", Uuid::new_v4()));
    for folder in [".git", "web", "api"] {
        std::fs::create_dir_all(repo.join(folder)).unwrap();
    }
    let mut first = launch(AgentKind::Antigravity);
    first.meta.workspace = repo.join("web");
    let store = store_with(&first).await;
    let _pending = store.announce_launch(AgentKind::Antigravity, &repo.join("api")).await;
    let in_folder = |session_id: &str, folder: &Path| {
        let mut event = logged(&first, session_id, 1);
        event.payload.session_folder = folder.to_str().map(str::to_string);
        event
    };

    // Either agent may report the root.
    store.ingest(in_folder("root", &repo)).await;
    assert_eq!(desks_of(&store, &first).await, [desk_id(&first)]);
    assert_eq!(store.remove_session("root").await, Dismissal::Removed);
    // Only the first one can report this folder.
    store.ingest(in_folder("web", &repo.join("web"))).await;
    std::fs::remove_dir_all(&repo).unwrap();

    assert_eq!(desks_of(&store, &first).await, ["web"]);
}

#[tokio::test]
async fn links_by_pid_and_session_id_do_not_wait() {
    let mut pi = launch(AgentKind::PiAgent);
    pi.meta.agent_session_id = Some("s1".into());
    for launched in [pi, launch(AgentKind::ClaudeCode)] {
        let store = store_with(&launched).await;
        let _pending = announce(&store, &launched).await;
        let mut event = logged(&launched, "s1", 1);
        event.kind = EventKind::SessionStart;
        event.payload.pid = Some(PID);

        store.ingest(event).await;

        assert_eq!(desks_of(&store, &launched).await, ["s1"]);
    }
}
