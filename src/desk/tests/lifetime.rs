//! When desks go offline, and when they may be removed.

use super::*;

const LONG: Duration = Duration::hours(24);

fn processes(live: &[u32]) -> LocalProcesses {
    LocalProcesses { host_id: host_name(), live: live.iter().copied().collect::<HashSet<_>>() }
}

fn tool_start(session_id: &str, tool: &str, timestamp: DateTime<Utc>) -> AgentEvent {
    let mut event = event(session_id, EventKind::ToolStart, timestamp);
    event.payload.tool_name = Some(tool.into());
    event
}

#[tokio::test]
async fn quiet_running_desks_are_kept() {
    let launched = running();
    let id = desk_id(&launched);
    let start = launched.meta.launched_at;
    let store = store_with(&launched).await;
    let mut rx = store.subscribe();
    // `ps` may miss the process, or may not answer at all.
    for local in [None, Some(processes(&[PID])), Some(processes(&[]))] {
        for age in [Duration::minutes(16), LONG] {
            store.sweep_stale(start + age, local.as_ref()).await;
            assert_eq!(session(&store, &id).await.state, ActivityState::Idle);
        }
    }
    assert!(received(&mut rx).is_empty());
}

#[tokio::test]
async fn a_busy_running_desk_turns_idle_but_not_offline() {
    let launched = running();
    let id = desk_id(&launched);
    let store = store_with(&launched).await;
    let now = Utc::now();

    assert_eq!(store.ingest(tool_start(&id, "Bash", now)).await.unwrap().state, ActivityState::Terminal);
    store.sweep_stale(now + Duration::minutes(1), Some(&processes(&[PID]))).await;
    assert_eq!(session(&store, &id).await.state, ActivityState::Terminal);
    store.sweep_stale(now + Duration::minutes(1), Some(&processes(&[]))).await;
    assert_eq!(session(&store, &id).await.state, ActivityState::Idle);

    store.ingest(tool_start(&id, "Bash", now)).await;
    store.sweep_stale(now + LONG, None).await;
    let desk = session(&store, &id).await;
    assert_eq!((desk.state, desk.active_tool), (ActivityState::Idle, None));
}

#[tokio::test]
async fn a_running_desk_outlives_its_parent() {
    let launched = running();
    let store = store_with(&launched).await;
    store.ingest(event("parent", EventKind::SessionEnd, Utc::now())).await;
    store.ingest(child_event("child", "parent")).await;
    link(&store, "child", &launched).await;

    store.sweep_stale(Utc::now(), None).await;

    assert_eq!(session(&store, "child").await.state, ActivityState::Idle);
}

#[tokio::test]
async fn session_end_keeps_a_running_desk_online() {
    let launched = running();
    let id = desk_id(&launched);
    let store = store_with(&launched).await;
    let mut offline = event(&id, EventKind::StateChange, Utc::now());
    offline.payload.state = Some(ActivityState::Offline);
    for ending in [event(&id, EventKind::SessionEnd, Utc::now()), offline] {
        let working = store.ingest(tool_start(&id, "Bash", Utc::now())).await.unwrap();
        assert_eq!(working.state, ActivityState::Terminal);

        let desk = store.ingest(ending).await.unwrap();

        assert_eq!((desk.state, desk.active_tool), (ActivityState::Idle, None));
    }
}

#[tokio::test]
async fn exited_and_lost_desks_stay_until_removed() {
    for status in [Exited, Lost] {
        let launched = running();
        let id = desk_id(&launched);
        let store = store_with(&launched).await;
        store.ingest(child_event("child", &id)).await;
        let ended = with_status(&launched, status);

        store.sync_terminals(std::slice::from_ref(&ended)).await;

        let desk = session(&store, &id).await;
        assert_eq!((desk.state, desk.pid), (ActivityState::Offline, None));
        assert_eq!(desk.terminal_status, Some(status));

        // Its sub-agents end like any others.
        store.sweep_stale(Utc::now(), None).await;
        assert_eq!(session(&store, "child").await.state, ActivityState::Offline);
        store.sweep_stale(Utc::now() + LONG, None).await;
        assert_eq!(session_ids(&store).await, [id]);

        store.sync_terminals(&[]).await;
        assert!(session_ids(&store).await.is_empty());
    }
}

#[tokio::test]
async fn late_events_do_not_revive_an_ended_desk() {
    for status in [Exited, Lost] {
        let ended = terminal(status, None);
        let id = desk_id(&ended);
        let store = store_with(&ended).await;
        for kind in [
            EventKind::SessionStart,
            EventKind::ToolStart,
            EventKind::ApprovalRequested,
            EventKind::Error,
            EventKind::StateChange,
        ] {
            let mut late = event(&id, kind, Utc::now());
            late.payload.tool_name = Some("Bash".into());
            late.payload.pid = Some(7);

            let desk = store.ingest(late).await.unwrap();

            assert_eq!(desk.state, ActivityState::Offline, "{kind:?}");
            assert_eq!((desk.active_tool, desk.pid), (None, None), "{kind:?}");
        }
    }
}

#[tokio::test]
async fn events_cannot_change_the_pid_of_a_desk() {
    let launched = running();
    let store = store_with(&launched).await;
    let mut other = event(&desk_id(&launched), EventKind::ToolEnd, Utc::now());
    other.payload.pid = Some(7);
    assert_eq!(store.ingest(other).await.unwrap().pid, Some(PID));
}

#[tokio::test(start_paused = true)]
async fn a_pending_state_does_not_revive_an_ended_desk() {
    let launched = running();
    let id = desk_id(&launched);
    let store = store_with(&launched).await;
    let now = Utc::now();
    store.ingest(tool_start(&id, "Read", now)).await;
    store.ingest(tool_start(&id, "Bash", now + Duration::milliseconds(100))).await;
    assert_eq!(session(&store, &id).await.pending_state, Some(ActivityState::Terminal));

    store.sync_terminals(&[with_status(&launched, Exited)]).await;
    tokio::time::sleep(std::time::Duration::from_secs(5)).await;

    let desk = session(&store, &id).await;
    assert_eq!((desk.state, desk.active_tool), (ActivityState::Offline, None));
}

#[tokio::test]
async fn a_lost_terminal_that_returns_is_idle_again() {
    let lost = terminal(Lost, None);
    let id = desk_id(&lost);
    let store = store_with(&lost).await;
    assert_eq!(session(&store, &id).await.state, ActivityState::Offline);

    store.sync_terminals(&[with_status(&lost, Running)]).await;

    let desk = session(&store, &id).await;
    assert_eq!((desk.state, desk.pid), (ActivityState::Idle, Some(PID)));
}

#[tokio::test]
async fn session_limit_spares_launched_desks() {
    let store = LabStore::with_lan(false, false);
    let statuses = [Running, Exited, Lost];
    let mut terminals: Vec<_> = (0..MAX_SESSIONS - 1)
        .map(|index| with_status(&running(), statuses[index % statuses.len()]))
        .collect();
    for terminal in &mut terminals {
        terminal.meta.launched_at = Utc::now() - LONG;
    }
    store.sync_terminals(&terminals).await;

    // The only session that may go is the newest one.
    store.ingest(event("s1", EventKind::SessionStart, Utc::now())).await;
    store.ingest(event("s2", EventKind::SessionStart, Utc::now())).await;
    let ids = session_ids(&store).await;
    assert_eq!(ids.len(), MAX_SESSIONS);
    assert!(!ids.contains(&"s1".into()) && ids.contains(&"s2".into()));

    // With only launched desks left, a new session is still accepted.
    terminals.push(running());
    store.sync_terminals(&terminals).await;
    store.remove_session("s2").await;
    store.ingest(event("s3", EventKind::SessionStart, Utc::now())).await;
    let ids = session_ids(&store).await;
    assert_eq!(ids.len(), MAX_SESSIONS + 1);
    assert!(ids.contains(&"s3".into()));
}
