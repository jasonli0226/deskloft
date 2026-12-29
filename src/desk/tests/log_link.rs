//! Launched agents that are followed through their logs, which report no PID.

use super::*;

const BY_FOLDER: [AgentKind; 3] = [AgentKind::Codex, AgentKind::Jas, AgentKind::Antigravity];

pub(super) fn launch(kind: AgentKind) -> Terminal {
    let mut terminal = running();
    terminal.meta.agent_kind = kind;
    terminal.meta.launched_at = Utc::now() - Duration::minutes(5);
    terminal
}

/// An event of a session in `/work` that started `seconds` after the launch.
pub(super) fn logged(terminal: &Terminal, session_id: &str, seconds: i64) -> AgentEvent {
    let mut event = event(session_id, EventKind::StateChange, Utc::now());
    event.agent_kind = terminal.meta.agent_kind;
    event.payload.state = Some(ActivityState::Thinking);
    event.payload.session_started_at =
        Some(terminal.meta.launched_at + Duration::seconds(seconds));
    in_folder(event, Some("/work"))
}

fn in_folder(mut event: AgentEvent, folder: Option<&str>) -> AgentEvent {
    event.payload.workspace_path = folder.map(str::to_string);
    event.payload.session_folder = event.payload.workspace_path.clone();
    event
}

async fn store_of(terminals: &[Terminal]) -> LabStore {
    let store = LabStore::with_lan(false, false);
    store.sync_terminals(terminals).await;
    store
}

async fn assert_not_linked(store: &LabStore, terminals: &[Terminal]) {
    for terminal in terminals {
        assert_eq!(desks_of(store, terminal).await, [desk_id(terminal)]);
    }
}

#[tokio::test]
async fn pi_links_by_session_id() {
    let mut launched = launch(AgentKind::PiAgent);
    launched.meta.agent_session_id = Some("pi:u1".into());
    let store = store_with(&launched).await;

    store.ingest(logged(&launched, "pi:u2", 1)).await;
    assert_not_linked(&store, std::slice::from_ref(&launched)).await;

    // The ID is enough.
    let mut event = in_folder(logged(&launched, "pi:u1", 1), None);
    event.payload.session_started_at = None;
    let desk = store.ingest(event).await.unwrap();
    assert_eq!((desk.pid, desk.control_mode), (Some(PID), ControlMode::Tmux));
    assert_eq!(session_ids(&store).await, ["pi:u1", "pi:u2"]);
}

#[tokio::test]
async fn jas_links_by_folder_and_start() {
    for kind in BY_FOLDER {
        let launched = launch(kind);
        let store = store_with(&launched).await;
        let mut other_kind = logged(&launched, "other-kind", 1);
        other_kind.agent_kind = AgentKind::Custom;
        store.ingest(other_kind).await;
        store.ingest(in_folder(logged(&launched, "elsewhere", 1), Some("/work/sub"))).await;
        assert_not_linked(&store, std::slice::from_ref(&launched)).await;

        let desk = store.ingest(logged(&launched, "s1", 0)).await.unwrap();

        assert_eq!(desk.terminal_id, Some(launched.meta.terminal_id.to_string()));
        assert_eq!(desk.terminal_status, Some(Running));
        assert_eq!((desk.pid, desk.control_mode), (Some(PID), ControlMode::Tmux));
        assert_eq!(session_ids(&store).await, ["elsewhere", "other-kind", "s1"]);

        // A later session of the same agent does not take the link.
        assert_eq!(store.ingest(logged(&launched, "s2", 9)).await.unwrap().terminal_id, None);
        assert_eq!(desks_of(&store, &launched).await, ["s1"]);
    }
}

#[tokio::test]
async fn a_subfolder_launch_links_through_the_repo_root() {
    let base = std::env::temp_dir().canonicalize().unwrap();
    let repo = base.join(format!("deskloft-{}", Uuid::new_v4()));
    let folder = repo.join("web/src");
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::create_dir(repo.join(".git")).unwrap();
    let mut launched = launch(AgentKind::Antigravity);
    launched.meta.workspace = folder.clone();
    for (reported, links) in [(&folder, true), (&repo, true), (&repo.join("web"), false)] {
        let store = store_with(&launched).await;
        let event = in_folder(logged(&launched, "s1", 1), reported.to_str());
        assert_eq!(store.ingest(event).await.unwrap().terminal_id.is_some(), links, "{reported:?}");
    }
    std::fs::remove_dir_all(&repo).unwrap();
}

#[tokio::test]
async fn folders_that_only_look_equal_do_not_link() {
    let long = format!("/work/{}", "x".repeat(150));
    let secrets = ["/work/API_KEY=first", "/work/API_KEY=second"];
    let pairs = [
        (format!("{long}/a"), format!("{long}/b")),
        (secrets[0].to_string(), secrets[1].to_string()),
    ];
    for (folder, reported) in pairs {
        let mut launched = launch(AgentKind::Jas);
        launched.meta.workspace = folder.into();
        let store = store_with(&launched).await;
        store.ingest(in_folder(logged(&launched, "s1", 1), Some(&reported))).await;
        assert_not_linked(&store, &[launched]).await;
    }
}

#[tokio::test]
async fn folders_in_the_home_folder_link() {
    let folder = Path::new(&std::env::var("HOME").unwrap()).join("deskloft-no-such-folder");
    let mut launched = launch(AgentKind::Jas);
    launched.meta.workspace = folder.clone();
    let store = store_with(&launched).await;
    let event = in_folder(logged(&launched, "s1", 1), folder.to_str());
    assert!(store.ingest(event).await.unwrap().terminal_id.is_some());
}

#[tokio::test]
async fn an_older_log_found_late_does_not_link() {
    for kind in BY_FOLDER {
        let launched = launch(kind);
        let store = store_with(&launched).await;
        store.ingest(logged(&launched, "older", -1)).await;
        let mut unknown = logged(&launched, "unknown-start", 1);
        unknown.payload.session_started_at = None;
        store.ingest(unknown).await;
        assert_not_linked(&store, std::slice::from_ref(&launched)).await;

        // Neither can be the launched one, so they are not in its way.
        store.ingest(logged(&launched, "s1", 1)).await;
        assert_eq!(desks_of(&store, &launched).await, ["s1"]);
    }
}

#[test]
fn outside_clients_cannot_set_what_links() {
    let mut payload = serde_json::to_value(EventPayload::default()).unwrap();
    payload["sessionStartedAt"] = "2026-01-01T00:00:00Z".into();
    payload["session_started_at"] = "2026-01-01T00:00:00Z".into();
    payload["loggedAt"] = "2026-01-01T00:00:00Z".into();
    payload["sessionFolder"] = "/work".into();
    let payload: EventPayload = serde_json::from_value(payload).unwrap();
    assert_eq!(payload, EventPayload::default());
}

#[tokio::test]
async fn ambiguous_launches_link_neither() {
    let (first, second) = (launch(AgentKind::Codex), launch(AgentKind::Codex));
    let both = [first.clone(), second.clone()];
    let store = store_of(&both).await;
    store.ingest(logged(&second, "s1", 1)).await;
    assert_not_linked(&store, &both).await;

    // s1 may be the agent that ended, so it cannot have the other terminal.
    let one_ended = [with_status(&first, Exited), second.clone()];
    store.sync_terminals(&one_ended).await;
    store.ingest(logged(&second, "s1", 1)).await;
    assert_not_linked(&store, &one_ended).await;
    store.sync_terminals(std::slice::from_ref(&second)).await;
    for id in ["s1", "s2"] {
        store.ingest(logged(&second, id, 1)).await;
        assert_not_linked(&store, std::slice::from_ref(&second)).await;
    }
}

#[tokio::test]
async fn ambiguous_sessions_do_not_link_later() {
    let launched = launch(AgentKind::Codex);
    let store = store_with(&launched).await;
    store.ingest_all(vec![logged(&launched, "s1", 1), logged(&launched, "s2", 2)]).await;
    assert_not_linked(&store, std::slice::from_ref(&launched)).await;

    // The launched agent is quiet for so long that its session is forgotten.
    for forgotten in [&["s1"][..], &["s2"]] {
        for id in forgotten {
            assert_eq!(store.remove_session(id).await, Dismissal::Removed);
        }
        store.ingest(logged(&launched, "s2", 2)).await;
        assert_not_linked(&store, std::slice::from_ref(&launched)).await;
    }
}

#[tokio::test]
async fn a_later_launch_does_not_compete_for_an_earlier_session() {
    let (first, mut second) = (launch(AgentKind::Jas), launch(AgentKind::Jas));
    second.meta.launched_at = first.meta.launched_at + Duration::seconds(10);
    let store = store_of(&[first.clone(), second.clone()]).await;

    store.ingest(logged(&first, "s1", 5)).await;
    store.ingest(logged(&first, "s2", 15)).await;

    assert_eq!(desks_of(&store, &first).await, ["s1"]);
    assert_eq!(desks_of(&store, &second).await, ["s2"]);
}

#[tokio::test]
async fn an_ended_launch_competes_only_for_sessions_from_its_lifetime() {
    let (first, second) = (launch(AgentKind::Jas), launch(AgentKind::Jas));
    let ended = with_status(&first, Exited);

    let store = store_of(&[ended.clone(), second.clone()]).await;
    store.ingest(logged(&second, "s1", 1)).await;
    assert_not_linked(&store, &[ended.clone(), second]).await;

    let store = store_with(&ended).await;
    let mut third = running();
    third.meta.launched_at = Utc::now();
    store.sync_terminals(&[ended, third.clone()]).await;
    store.ingest(logged(&third, "s3", 1)).await;
    assert_eq!(desks_of(&store, &third).await, ["s3"]);
}

#[tokio::test]
async fn an_ended_session_neither_links_nor_competes() {
    let launched = launch(AgentKind::Jas);
    let store = store_with(&launched).await;
    let mut end = logged(&launched, "run", 1);
    end.kind = EventKind::SessionEnd;
    end.payload.state = None;

    let events = vec![logged(&launched, "run", 1), end, logged(&launched, "s1", 1)];
    store.ingest_all(events).await;

    assert_eq!(desks_of(&store, &launched).await, ["s1"]);
    assert_eq!(session(&store, "run").await.control_mode, ControlMode::Readonly);
}

#[tokio::test]
async fn a_session_links_once_its_folder_is_known() {
    let launched = launch(AgentKind::Antigravity);
    let store = store_with(&launched).await;
    store.ingest(in_folder(logged(&launched, "s1", 1), None)).await;
    // This may be the launched agent, but so may s1.
    store.ingest(logged(&launched, "s2", 1)).await;
    assert_not_linked(&store, std::slice::from_ref(&launched)).await;

    store.ingest(in_folder(logged(&launched, "s1", 1), Some("/elsewhere"))).await;
    // The event itself need not name the folder again.
    store.ingest(in_folder(logged(&launched, "s2", 1), None)).await;

    assert_eq!(desks_of(&store, &launched).await, ["s2"]);
}

#[tokio::test]
async fn a_session_known_before_its_launch_links_with_its_next_event() {
    let launched = launch(AgentKind::Jas);
    let store = LabStore::with_lan(false, false);
    assert_eq!(store.ingest(logged(&launched, "s1", 1)).await.unwrap().terminal_id, None);
    store.sync_terminals(std::slice::from_ref(&launched)).await;

    store.ingest(logged(&launched, "s1", 1)).await;

    assert_eq!(session_ids(&store).await, ["s1"]);
}

#[tokio::test]
async fn sub_agents_never_link() {
    let mut pi = launch(AgentKind::PiAgent);
    pi.meta.agent_session_id = Some("child".into());
    let claude = launch(AgentKind::ClaudeCode);
    let launches = BY_FOLDER.map(launch).into_iter().chain([pi, claude]);
    for launched in launches {
        let store = store_with(&launched).await;
        let mut child = logged(&launched, "child", 1);
        child.payload.parent_session_id = Some("parent".into());
        child.payload.pid = Some(PID);
        child.kind = EventKind::SessionStart;
        assert_eq!(store.ingest(child).await.unwrap().terminal_id, None);
        assert_not_linked(&store, std::slice::from_ref(&launched)).await;

        // The parent may become known later.
        let store = LabStore::with_lan(false, false);
        store.ingest(logged(&launched, "child", 1)).await;
        store.sync_terminals(std::slice::from_ref(&launched)).await;
        let mut child = logged(&launched, "child", 1);
        child.payload.parent_session_id = Some("parent".into());
        child.payload.pid = Some(PID);
        assert_eq!(store.ingest(child).await.unwrap().terminal_id, None);
    }
}

#[tokio::test]
async fn other_hosts_never_link() {
    let mut pi = launch(AgentKind::PiAgent);
    pi.meta.agent_session_id = Some("s1".into());
    let claude = launch(AgentKind::ClaudeCode);
    let launches = BY_FOLDER.map(launch).into_iter().chain([pi, claude]);
    for launched in launches {
        let store = store_with(&launched).await;
        let mut remote = logged(&launched, "s1", 1);
        remote.host_id = "another-host".into();
        remote.payload.pid = Some(PID);
        remote.kind = EventKind::SessionStart;
        assert_eq!(store.ingest(remote).await.unwrap().terminal_id, None);
        assert_not_linked(&store, &[launched]).await;
    }
}

#[tokio::test]
async fn logs_link_again_after_a_hub_restart() {
    let launched = launch(AgentKind::Codex);
    for _ in 0..2 {
        let store = store_with(&launched).await;
        store.ingest(logged(&launched, "s1", 1)).await;
        assert_eq!(session_ids(&store).await, ["s1"]);
    }
}

#[tokio::test]
async fn a_batch_sends_each_session_once_and_in_its_final_state() {
    let launched = launch(AgentKind::Jas);
    let store = store_with(&launched).await;
    let mut rx = store.subscribe();
    store.ingest_all(vec![logged(&launched, "s1", 1), logged(&launched, "s1", 1)]).await;
    let messages = received(&mut rx);
    assert!(
        matches!(&messages[..], [
            ServerMessage::SessionUpsert { session },
            ServerMessage::SessionRemoved { session_id },
        ] if session.recent_activity.len() == 2 && *session_id == desk_id(&launched)),
        "{messages:?}"
    );
}
