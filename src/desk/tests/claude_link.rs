//! Launched Claude Code agents: the hooks report the PID, which is that of the pane.

use super::*;

pub(super) const OTHER_PID: u32 = 7;

pub(super) fn claude() -> Terminal {
    let mut terminal = running();
    terminal.meta.agent_kind = AgentKind::ClaudeCode;
    terminal
}

pub(super) fn hook(session_id: &str, kind: EventKind, pid: Option<u32>) -> AgentEvent {
    let mut event = event(session_id, kind, Utc::now());
    event.agent_kind = AgentKind::ClaudeCode;
    event.payload.pid = pid;
    if kind == EventKind::SessionStart {
        event.payload.state = Some(ActivityState::Idle);
    }
    event
}

pub(super) fn start(session_id: &str) -> AgentEvent {
    hook(session_id, EventKind::SessionStart, Some(PID))
}

pub(super) fn end(session_id: &str) -> AgentEvent {
    hook(session_id, EventKind::SessionEnd, Some(PID))
}

pub(super) fn stop(session_id: &str) -> AgentEvent {
    let mut event = hook(session_id, EventKind::StateChange, Some(PID));
    event.payload.state = Some(ActivityState::Idle);
    event
}

pub(super) fn tool(session_id: &str) -> AgentEvent {
    let mut event = hook(session_id, EventKind::ToolStart, None);
    event.payload.tool_name = Some("Bash".into());
    event
}

pub(super) fn assert_linked(session: &AgentSession, terminal: &Terminal) {
    assert_eq!(session.terminal_id, Some(terminal.meta.terminal_id.to_string()));
    assert_eq!(session.terminal_status, Some(terminal.status));
    assert_eq!((session.control_mode, session.pid), (ControlMode::Tmux, terminal.pid));
}

pub(super) fn assert_ended(session: &AgentSession) {
    assert_eq!((&session.terminal_id, session.terminal_status), (&None, None));
    assert_eq!((session.control_mode, session.pid), (ControlMode::Readonly, None));
    assert_eq!((session.state, &session.active_tool), (ActivityState::Offline, &None));
}

#[tokio::test]
async fn claude_links_by_pid() {
    let launched = claude();
    let store = store_with(&launched).await;

    // Hooks of tools have no PID.
    assert_eq!(store.ingest(tool("s1")).await.unwrap().terminal_id, None);
    let answer = store.ingest(stop("s1")).await.unwrap();

    assert_linked(&answer, &launched);
    assert_eq!(session_ids(&store).await, ["s1"]);
    assert_eq!(session(&store, "s1").await, answer);
    // The rules of launched desks apply at once.
    assert_eq!(store.ingest(end("s1")).await.unwrap().state, ActivityState::Idle);
    assert_eq!(store.remove_session("s1").await, Dismissal::HasTerminal);
}

#[tokio::test]
async fn clear_moves_the_link() {
    let orders: [&[fn() -> AgentEvent]; 4] = [
        &[|| end("old"), || start("new")],
        &[|| start("new"), || end("old")],
        &[|| start("new"), || end("old"), || stop("old"), || tool("old")],
        &[|| end("old"), || start("new"), || tool("old"), || stop("old")],
    ];
    for (index, order) in orders.iter().enumerate() {
        let launched = claude();
        let store = store_with(&launched).await;
        store.ingest(start("old")).await;
        store.ingest(tool("old")).await;
        for event in *order {
            store.ingest(event()).await;
        }

        assert_linked(&session(&store, "new").await, &launched);
        assert_ended(&session(&store, "old").await);
        assert_eq!(session_ids(&store).await, ["new", "old"], "order {index}");

        // The pane still runs, but that says nothing about the old session.
        let local = LocalProcesses { host_id: host_name(), live: HashSet::from([PID]) };
        store.sweep_stale(Utc::now() + Duration::minutes(16), Some(&local)).await;
        assert_eq!(session_ids(&store).await, ["new"], "order {index}");
    }
}

#[tokio::test]
async fn a_replaced_session_leaves_soon_after_its_end_not_its_last_activity() {
    let launched = claude();
    let store = store_with(&launched).await;
    let mut old = start("old");
    old.timestamp = Utc::now() - Duration::hours(3);
    store.ingest(old).await;
    store.ingest(start("new")).await;

    store.sweep_stale(Utc::now() + Duration::minutes(1), None).await;

    assert_ended(&session(&store, "old").await);
}

#[tokio::test]
async fn late_events_do_not_move_the_link_back() {
    let launched = claude();
    let store = store_with(&launched).await;
    let mut late_start = start("old");
    late_start.timestamp -= Duration::milliseconds(50);
    let mut late_stop = stop("forgotten");
    late_stop.timestamp -= Duration::milliseconds(50);
    store.ingest(start("old")).await;
    store.ingest(start("new")).await;

    let forgotten_end = end("forgotten-too");
    for late in [stop("old"), tool("old"), end("old"), late_start, late_stop, forgotten_end] {
        let id = late.session_id.clone();
        assert_ended(&store.ingest(late).await.unwrap());
        assert_ended(&session(&store, &id).await);
        assert_eq!(desks_of(&store, &launched).await, ["new"]);
    }
}

#[tokio::test]
async fn compaction_keeps_the_link() {
    let launched = claude();
    let store = store_with(&launched).await;
    store.ingest(start("s1")).await;
    // The hook sends a compact start as a state change.
    let mut compact = hook("s1", EventKind::StateChange, Some(PID));
    compact.payload.state = Some(ActivityState::Thinking);

    let desk = store.ingest(compact).await.unwrap();

    assert_linked(&desk, &launched);
    assert_eq!(desk.state, ActivityState::Thinking);
    assert_eq!(session_ids(&store).await, ["s1"]);
}

#[tokio::test]
async fn a_new_session_takes_the_link_even_if_its_start_was_missed() {
    let launched = claude();
    let store = store_with(&launched).await;
    store.ingest(start("old")).await;

    assert_linked(&store.ingest(stop("new")).await.unwrap(), &launched);

    assert_ended(&session(&store, "old").await);
}

#[tokio::test]
async fn resume_moves_the_link_to_the_earlier_session() {
    let launched = claude();
    let store = store_with(&launched).await;
    for id in ["first", "second", "first"] {
        assert_linked(&store.ingest(start(id)).await.unwrap(), &launched);
    }
    assert_ended(&session(&store, "second").await);
    // It is a normal desk again.
    assert_eq!(store.ingest(tool("first")).await.unwrap().active_tool.as_deref(), Some("Bash"));
}

#[tokio::test]
async fn a_replaced_session_can_go_on_in_another_process() {
    let launched = claude();
    let store = store_with(&launched).await;
    store.ingest(start("old")).await;
    store.ingest(start("new")).await;

    let resumed = store.ingest(hook("old", EventKind::SessionStart, Some(OTHER_PID))).await.unwrap();

    assert_eq!((resumed.state, resumed.pid), (ActivityState::Idle, Some(OTHER_PID)));
    assert_eq!(resumed.control_mode, ControlMode::Readonly);
    let busy = store.ingest(tool("old")).await.unwrap();
    assert_eq!(busy.active_tool.as_deref(), Some("Bash"));
    assert_eq!(desks_of(&store, &launched).await, ["new"]);
}

#[tokio::test]
async fn a_session_resumed_in_another_terminal_gives_the_first_its_launch_desk_back() {
    let (first, mut second) = (claude(), claude());
    second.pid = Some(OTHER_PID);
    let terminals = [first.clone(), second.clone()];
    let store = LabStore::with_lan(false, false);
    store.sync_terminals(&terminals).await;
    store.ingest(start("s1")).await;

    let moved = store.ingest(hook("s1", EventKind::SessionStart, Some(OTHER_PID))).await.unwrap();
    assert_linked(&moved, &second);
    store.sync_terminals(&terminals).await;

    assert_eq!(desks_of(&store, &first).await, [desk_id(&first)]);
    // Events of the first process do not pull it back and forth.
    assert_linked(&store.ingest(stop("s1")).await.unwrap(), &second);
}

#[tokio::test]
async fn a_nested_claude_does_not_link() {
    let launched = claude();
    let store = store_with(&launched).await;

    let nested = store.ingest(hook("nested", EventKind::SessionStart, Some(OTHER_PID))).await.unwrap();

    assert_eq!((nested.terminal_id, nested.pid), (None, Some(OTHER_PID)));
    assert_eq!(nested.control_mode, ControlMode::Readonly);
    assert_eq!(desks_of(&store, &launched).await, [desk_id(&launched)]);

    // Another kind of agent with this PID is not the launched one either.
    let mut codex = start("codex");
    codex.agent_kind = AgentKind::Codex;
    assert_eq!(store.ingest(codex).await.unwrap().terminal_id, None);
}

#[tokio::test]
async fn sub_agents_stay_with_their_parent_when_the_link_moves() {
    let launched = claude();
    let store = store_with(&launched).await;
    store.ingest(start("old")).await;
    let mut child = start("old:a1");
    child.payload.parent_session_id = Some("old".into());
    store.ingest(child).await;

    store.ingest(start("new")).await;

    let child = session(&store, "old:a1").await;
    assert_eq!(child.parent_session_id.as_deref(), Some("old"));
    assert_eq!(child.terminal_id, None);
    store.sweep_stale(Utc::now(), None).await;
    assert_eq!(session(&store, "old:a1").await.state, ActivityState::Offline);
}

#[tokio::test]
async fn links_again_after_a_hub_restart() {
    let launched = claude();
    let before = store_with(&launched).await;
    before.ingest(start("s1")).await;

    let store = store_with(&launched).await;
    assert_eq!(session_ids(&store).await, [desk_id(&launched)]);
    assert_eq!(store.ingest(tool("s1")).await.unwrap().terminal_id, None);
    assert_linked(&store.ingest(stop("s1")).await.unwrap(), &launched);
    assert_eq!(session_ids(&store).await, ["s1"]);

    // The end of a session cannot be the start of a link.
    let store = store_with(&launched).await;
    assert_eq!(store.ingest(end("s0")).await.unwrap().terminal_id, None);
    assert_linked(&store.ingest(start("s1")).await.unwrap(), &launched);
}

#[tokio::test]
async fn the_linked_desk_is_sent_before_the_launch_desk_is_removed() {
    let launched = claude();
    let store = store_with(&launched).await;
    let mut rx = store.subscribe();

    store.ingest(start("old")).await;
    let messages = received(&mut rx);
    let [ServerMessage::SessionUpsert { session }, ServerMessage::SessionRemoved { session_id }] =
        &messages[..]
    else {
        panic!("{messages:?}");
    };
    assert_eq!(session.session_id, "old");
    assert_linked(session, &launched);
    assert_eq!(*session_id, desk_id(&launched));

    store.ingest(start("new")).await;
    let messages = received(&mut rx);
    let [ServerMessage::SessionUpsert { session: new }, ServerMessage::SessionUpsert { session: old }] =
        &messages[..]
    else {
        panic!("{messages:?}");
    };
    assert_linked(new, &launched);
    assert_eq!(old.session_id, "old");
    assert_ended(old);
}

#[tokio::test]
async fn only_running_terminals_are_linked() {
    for status in [Exited, Lost] {
        let launched = claude();
        let store = store_with(&with_status(&launched, status)).await;
        assert_eq!(store.ingest(start("s1")).await.unwrap().terminal_id, None);
    }
}

#[tokio::test]
async fn telemetry_after_the_removal_opens_an_ordinary_session() {
    let launched = claude();
    let store = store_with(&launched).await;
    store.ingest(start("s1")).await;
    store.sync_terminals(&[]).await;
    assert!(session_ids(&store).await.is_empty());

    let late = store.ingest(hook("s1", EventKind::StateChange, Some(OTHER_PID))).await.unwrap();

    assert_eq!((late.terminal_id, late.control_mode), (None, ControlMode::Readonly));
    let dead = LocalProcesses { host_id: host_name(), live: HashSet::new() };
    store.sweep_stale(Utc::now(), Some(&dead)).await;
    assert_eq!(session(&store, "s1").await.state, ActivityState::Offline);
    store.sweep_stale(Utc::now() + Duration::minutes(16), Some(&dead)).await;
    assert!(session_ids(&store).await.is_empty());
}
