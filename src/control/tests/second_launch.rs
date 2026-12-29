//! Logs that are read while a launch request is still at work.

use chrono::Utc;

use super::*;
use crate::model::{AgentEvent, EventKind, EventPayload};
use crate::terminal::tests::hold_operations;
use crate::terminal::tmux::test_server::TestServer;

struct Hub {
    app: Router,
    store: LabStore,
    terminals: Terminals,
    folder: String,
}

impl Hub {
    fn new(server: &TestServer, terminals: Terminals) -> Self {
        let store = LabStore::with_lan(false, false);
        let control = Control::new(terminals.clone(), TOKEN.into());
        let app = app_with(Some(control), None, store.clone());
        Self { app, store, terminals, folder: server.dir.to_str().unwrap().to_string() }
    }

    /// Adds the desk of a jas agent that has not reported activity yet.
    async fn add_first(&self) -> Uuid {
        let mut first = terminal(TerminalStatus::Running, Some(42));
        first.meta.workspace = self.folder.clone().into();
        insert(&self.terminals, &first).await;
        self.store.sync_desks(&self.terminals).await;
        first.meta.terminal_id
    }

    /// Sends the request and waits until its launch is announced.
    async fn start_launch(&self) -> tokio::task::JoinHandle<(StatusCode, Value)> {
        let app = self.app.clone();
        let request = tokio::spawn(async move { send(&app, launch_request("jas", "~")).await });
        self.wait_for_pending(1).await;
        request
    }

    async fn wait_for_pending(&self, count: usize) {
        let what = format!("{count} launches in progress");
        wait_until(&what, async || self.store.pending.list().len() == count).await;
    }

    /// Reports activity of a session that started now. Returns its terminal.
    async fn report(&self, session_id: &str) -> Option<String> {
        let event = AgentEvent {
            event_id: Uuid::new_v4().to_string(),
            session_id: session_id.into(),
            host_id: crate::hook::host_name(),
            agent_kind: AgentKind::Jas,
            timestamp: Utc::now(),
            kind: EventKind::StateChange,
            payload: EventPayload {
                session_started_at: Some(Utc::now()),
                session_folder: Some(self.folder.clone()),
                ..EventPayload::default()
            },
        };
        self.store.ingest(event).await.unwrap().terminal_id
    }
}

#[tokio::test]
async fn a_launch_request_is_announced_until_its_desk_exists() {
    let Some((server, terminals)) = setup() else {
        return;
    };
    let hub = Hub::new(&server, terminals);
    let operations = hold_operations(&hub.terminals).await;
    let request = hub.start_launch().await;
    assert!(server.panes().is_empty());

    drop(operations);
    let (status, body) = request.await.unwrap();

    assert_eq!(status, StatusCode::CREATED, "{body}");
    assert!(hub.store.pending.list().is_empty());
    assert_eq!(hub.report("s1").await.as_deref(), body["terminalId"].as_str());
}

#[tokio::test]
async fn a_session_waits_until_a_launch_has_failed() {
    let Some((server, _)) = setup() else {
        return;
    };
    let hub = Hub::new(&server, registry(&server, broken_tmux()));
    let first = hub.add_first().await;
    let operations = hold_operations(&hub.terminals).await;
    let request = hub.start_launch().await;
    assert_eq!(hub.report("s1").await, None);

    drop(operations);
    assert_error(&request.await.unwrap(), StatusCode::INTERNAL_SERVER_ERROR, "tmux failed");

    hub.wait_for_pending(0).await;
    assert_eq!(hub.report("s1").await, Some(first.to_string()));
}

/// After a timeout the agent may run anyway.
#[tokio::test]
async fn a_failed_launch_that_did_start_is_known_before_matching_goes_on() {
    let Some((server, _)) = setup() else {
        return;
    };
    let hub = Hub::new(&server, registry(&server, broken_tmux()));
    hub.add_first().await;
    let operations = hold_operations(&hub.terminals).await;
    let request = hub.start_launch().await;
    let mut started = terminal(TerminalStatus::Running, Some(43));
    started.meta.workspace = hub.folder.clone().into();
    insert(&hub.terminals, &started).await;

    drop(operations);
    assert_ne!(request.await.unwrap().0, StatusCode::CREATED);
    hub.wait_for_pending(0).await;

    assert_eq!(hub.store.snapshot().await.len(), 2);
    assert_eq!(hub.report("s2").await, None);
}

#[tokio::test]
async fn a_dropped_request_withdraws_its_launch() {
    let Some((server, terminals)) = setup() else {
        return;
    };
    let hub = Hub::new(&server, terminals);
    let operations = hold_operations(&hub.terminals).await;
    hub.start_launch().await.abort();

    drop(operations);
    hub.wait_for_pending(0).await;

    // The launch itself was finished.
    assert_eq!(server.panes().len(), 1);
    assert_eq!(hub.store.snapshot().await.len(), 1);
}
