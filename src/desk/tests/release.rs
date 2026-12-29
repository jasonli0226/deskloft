//! Sessions that give their terminal back: resumed elsewhere after its agent ended, or found
//! to be a sub-agent.

use super::log_link::{launch, logged};
use super::*;
use crate::desk::matching::AFTER_END_MARGIN;

const OTHER_PID: u32 = 7;

fn hook(kind: EventKind, pid: Option<u32>) -> AgentEvent {
    let mut event = event("s1", kind, Utc::now());
    event.agent_kind = AgentKind::ClaudeCode;
    event.payload.pid = pid;
    event
}

async fn sync(store: &LabStore, terminal: &Terminal) {
    store.sync_terminals(std::slice::from_ref(terminal)).await;
}

/// A Claude session `s1` whose terminal has ended.
async fn ended_claude(status: TerminalStatus) -> (LabStore, Terminal) {
    let launched = launch(AgentKind::ClaudeCode);
    let store = store_with(&launched).await;
    store.ingest(hook(EventKind::SessionStart, Some(PID))).await;
    let ended = with_status(&launched, status);
    sync(&store, &ended).await;
    assert_eq!(desks_of(&store, &launched).await, ["s1"]);
    (store, ended)
}

/// A session `s1` of a followed agent whose terminal has ended.
async fn ended_logged(kind: AgentKind, status: TerminalStatus) -> (LabStore, Terminal) {
    let mut launched = launch(kind);
    launched.meta.agent_session_id = Some("s1".into());
    let store = store_with(&launched).await;
    store.ingest(logged(&launched, "s1", 1)).await;
    let ended = with_status(&launched, status);
    sync(&store, &ended).await;
    assert_eq!(desks_of(&store, &launched).await, ["s1"]);
    (store, ended)
}

fn logged_after_end(terminal: &Terminal, after: Duration) -> AgentEvent {
    let mut event = logged(terminal, "s1", 1);
    event.payload.logged_at = Some(Utc::now() + after);
    event
}

#[tokio::test]
async fn a_claude_session_resumed_elsewhere_leaves_the_ended_terminal() {
    for status in [Exited, Lost] {
        let (store, ended) = ended_claude(status).await;

        // The hub may have missed the start. Hooks of permission prompts have no PID.
        let mut prompt = hook(EventKind::StateChange, Some(OTHER_PID));
        prompt.payload.state = Some(ActivityState::Thinking);
        let desk = store.ingest(prompt).await.unwrap();
        assert_eq!((desk.state, &desk.terminal_id), (ActivityState::Thinking, &None));
        let desk = store.ingest(hook(EventKind::ApprovalRequested, None)).await.unwrap();

        assert_eq!((desk.state, desk.pid), (ActivityState::WaitingApproval, Some(OTHER_PID)));
        assert_eq!((desk.terminal_id, desk.terminal_status), (None, None));
        assert_eq!(desk.control_mode, ControlMode::Readonly);
        sync(&store, &ended).await;
        let launch_desk = session(&store, &desk_id(&ended)).await;
        assert_eq!(launch_desk.state, ActivityState::Offline);
        assert_eq!(launch_desk.terminal_status, Some(status));
        assert_eq!(session_ids(&store).await.len(), 2);

        // It lives and ends by its own process.
        let dead = LocalProcesses { host_id: host_name(), live: HashSet::from([PID]) };
        store.sweep_stale(Utc::now(), Some(&dead)).await;
        assert_eq!(session(&store, "s1").await.state, ActivityState::Offline);
        assert_eq!(store.remove_session("s1").await, Dismissal::Removed);
    }
}

#[tokio::test]
async fn late_events_of_the_ended_claude_do_not_release_the_terminal() {
    for status in [Exited, Lost] {
        let (store, ended) = ended_claude(status).await;
        let mut other_host = hook(EventKind::SessionStart, Some(OTHER_PID));
        other_host.host_id = "another-host".into();
        let mut tool = hook(EventKind::ToolStart, None);
        tool.payload.logged_at = Some(Utc::now() + Duration::hours(1));
        for late in [
            hook(EventKind::ApprovalRequested, Some(PID)),
            hook(EventKind::SessionStart, Some(PID)),
            hook(EventKind::ApprovalRequested, None),
            tool,
            other_host,
        ] {
            let desk = store.ingest(late).await.unwrap();
            assert_eq!((desk.state, desk.pid), (ActivityState::Offline, None));
            assert_eq!(desks_of(&store, &ended).await, ["s1"]);
        }
    }
}

#[tokio::test]
async fn another_process_does_not_release_a_running_terminal() {
    let launched = launch(AgentKind::ClaudeCode);
    let store = store_with(&launched).await;
    store.ingest(hook(EventKind::SessionStart, Some(PID))).await;
    let desk = store.ingest(hook(EventKind::StateChange, Some(OTHER_PID))).await.unwrap();
    assert_eq!((desk.pid, desk.control_mode), (Some(PID), ControlMode::Tmux));
    assert_eq!(desks_of(&store, &launched).await, ["s1"]);
}

#[tokio::test]
async fn followed_agents_leave_the_ended_terminal_with_clearly_later_activity() {
    let kinds = [AgentKind::Codex, AgentKind::Jas, AgentKind::Antigravity, AgentKind::PiAgent];
    for kind in kinds {
        for status in [Exited, Lost] {
            let (store, ended) = ended_logged(kind, status).await;
            let mut heartbeat = logged_after_end(&ended, Duration::zero());
            heartbeat.payload.logged_at = None;
            heartbeat.payload.state = None;
            heartbeat.timestamp = Utc::now() + Duration::hours(1);
            let within = AFTER_END_MARGIN - Duration::seconds(1);
            for late in [logged_after_end(&ended, within), heartbeat] {
                assert_eq!(store.ingest(late).await.unwrap().state, ActivityState::Offline);
                assert_eq!(desks_of(&store, &ended).await, ["s1"]);
            }

            let beyond = AFTER_END_MARGIN + Duration::seconds(1);
            let resumed = store.ingest(logged_after_end(&ended, beyond)).await.unwrap();

            assert_eq!(resumed.state, ActivityState::Thinking);
            assert_eq!((resumed.terminal_id, resumed.pid), (None, None));
            assert_eq!(resumed.control_mode, ControlMode::Readonly);
            sync(&store, &ended).await;
            assert_eq!(desks_of(&store, &ended).await, [desk_id(&ended)]);
            assert_eq!(session(&store, &desk_id(&ended)).await.state, ActivityState::Offline);
        }
    }
}

#[tokio::test]
async fn a_lost_terminal_that_returns_does_not_get_the_session_back() {
    let (claude, lost_claude) = ended_claude(Lost).await;
    claude.ingest(hook(EventKind::SessionStart, Some(OTHER_PID))).await;
    let mut cases = vec![(claude, lost_claude, hook(EventKind::StateChange, Some(PID)))];
    for kind in [AgentKind::Jas, AgentKind::PiAgent] {
        let (store, lost) = ended_logged(kind, Lost).await;
        let resumed = logged_after_end(&lost, AFTER_END_MARGIN * 2);
        store.ingest(resumed.clone()).await;
        let next = AgentEvent { event_id: "next".into(), ..resumed };
        cases.push((store, lost, next));
    }
    for (store, lost, next) in cases {
        let back = with_status(&lost, Running);
        for _ in 0..2 {
            sync(&store, &back).await;
            assert_eq!(desks_of(&store, &back).await, [desk_id(&back)]);
            let desk = session(&store, &desk_id(&back)).await;
            assert_eq!((desk.state, desk.pid), (ActivityState::Idle, Some(PID)));
            let separate = store.ingest(next.clone()).await.unwrap();
            assert_eq!(separate.control_mode, ControlMode::Readonly);
            assert_eq!(separate.terminal_id, None);
        }
    }
}

#[tokio::test]
async fn a_released_session_can_link_to_a_new_launch() {
    let (store, ended) = ended_claude(Exited).await;
    store.ingest(hook(EventKind::StateChange, Some(OTHER_PID))).await;
    let mut next = launch(AgentKind::ClaudeCode);
    next.pid = Some(99);
    store.sync_terminals(&[ended.clone(), next.clone()]).await;

    store.ingest(hook(EventKind::SessionStart, next.pid)).await;

    assert_eq!(desks_of(&store, &next).await, ["s1"]);
    assert_eq!(desks_of(&store, &ended).await, [desk_id(&ended)]);
}

#[tokio::test]
async fn an_agent_that_works_in_another_repository_keeps_its_own_terminal() {
    let (mut first, mut second) = (launch(AgentKind::Antigravity), launch(AgentKind::Antigravity));
    first.meta.workspace = "/a".into();
    second.meta.workspace = "/b".into();
    let store = LabStore::with_lan(false, false);
    store.sync_terminals(&[first.clone(), second.clone()]).await;
    let mut event = logged(&first, "s1", 1);
    event.payload.workspace_path = Some("/b".into());
    event.payload.session_folder = None;
    assert_eq!(store.ingest(event.clone()).await.unwrap().terminal_id, None);

    event.event_id = "next".into();
    event.payload.session_folder = Some("/a".into());
    assert_eq!(store.ingest(event).await.unwrap().workspace_path, "/b");

    assert_eq!(desks_of(&store, &first).await, ["s1"]);
    assert_eq!(desks_of(&store, &second).await, [desk_id(&second)]);
}

#[tokio::test]
async fn a_parent_that_arrives_late_takes_the_link_away() {
    let launched = launch(AgentKind::Antigravity);
    let store = store_with(&launched).await;
    store.ingest(logged(&launched, "child", 1)).await;
    assert_eq!(desks_of(&store, &launched).await, ["child"]);
    let mut late = logged(&launched, "child", 1);
    late.payload.parent_session_id = Some("s1".into());

    let child = store.ingest(late).await.unwrap();

    assert_eq!(child.parent_session_id.as_deref(), Some("s1"));
    assert_eq!((child.terminal_id, child.terminal_status, child.pid), (None, None, None));
    assert_eq!(child.control_mode, ControlMode::Readonly);
    sync(&store, &launched).await;
    assert_eq!(desks_of(&store, &launched).await, [desk_id(&launched)]);
    store.ingest(logged(&launched, "s1", 1)).await;
    assert_eq!(desks_of(&store, &launched).await, ["s1"]);
}

#[tokio::test]
async fn a_session_with_a_late_parent_stops_competing() {
    let launched = launch(AgentKind::Antigravity);
    let store = store_with(&launched).await;
    let mut child = logged(&launched, "child", 1);
    child.payload.session_folder = None;
    store.ingest(child.clone()).await;
    store.ingest(logged(&launched, "s1", 1)).await;
    assert_eq!(desks_of(&store, &launched).await, [desk_id(&launched)]);

    child.event_id = "with-parent".into();
    child.payload.parent_session_id = Some("s1".into());
    child.payload.session_folder = Some("/work".into());
    store.ingest(child).await;
    store.ingest(logged(&launched, "s1", 1)).await;

    assert_eq!(desks_of(&store, &launched).await, ["s1"]);
}

#[tokio::test]
async fn an_event_from_another_host_does_not_name_a_parent() {
    let launched = launch(AgentKind::Antigravity);
    let store = store_with(&launched).await;
    store.ingest(logged(&launched, "s1", 1)).await;
    store.ingest(logged(&launched, "unlinked", 1)).await;
    for id in ["s1", "unlinked"] {
        let mut remote = logged(&launched, id, 1);
        remote.host_id = "another-host".into();
        remote.payload.parent_session_id = Some("parent".into());

        let desk = store.ingest(remote).await.unwrap();

        assert_eq!(desk.parent_session_id, None);
        assert_eq!(desks_of(&store, &launched).await, ["s1"]);
    }
}
