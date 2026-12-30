//! Desks of agents that are launched and removed through the API.

use std::io::Write;
use std::os::unix::fs::PermissionsExt;
use std::sync::Mutex;

use super::*;
use crate::launch_key;
use crate::model::{ActivityState, ControlMode};
use crate::terminal::tests::forget;

mod forged;

const HUB_TOKEN: &str = "hub-token-0123456789";

/// The hub, with a hub token, and its store.
fn hub(terminals: Terminals) -> (Router, LabStore) {
    let store = LabStore::with_lan(false, false);
    let control = Control::new(terminals, TOKEN.into());
    (app_with(Some(control), Some(HUB_TOKEN), store.clone()), store)
}

/// A request with the hub token, which is all that telemetry needs.
fn telemetry(method: Method, uri: &str, body: &str) -> Request<Body> {
    let bearer = format!("Bearer {HUB_TOKEN}");
    let headers = [
        ("host", HOST),
        ("authorization", bearer.as_str()),
        ("content-type", "application/json"),
    ];
    request(method, uri, &headers, body)
}

async fn launch(app: &Router, kind: &str) -> Uuid {
    let (status, body) = send(app, launch_request(kind, "~")).await;
    assert_eq!(status, StatusCode::CREATED, "{body}");
    body["terminalId"].as_str().unwrap().parse().unwrap()
}

#[tokio::test]
async fn launch_opens_a_desk() {
    let Some((_server, terminals)) = setup() else {
        return;
    };
    let (app, store) = hub(terminals.clone());

    let id = launch(&app, "pi-agent").await;

    let desks = store.snapshot().await;
    assert_eq!(desks.len(), 1);
    assert_eq!(desks[0].session_id, format!("launch:{id}"));
    assert_eq!(desks[0].terminal_id, Some(id.to_string()));
    assert_eq!(desks[0].terminal_status, Some(TerminalStatus::Running));
    assert_eq!(desks[0].control_mode, ControlMode::Tmux);
    assert_eq!(desks[0].state, ActivityState::Idle);
    assert_eq!(desks[0].pid, terminals.get(id).await.unwrap().pid);
    assert!(desks[0].pid.is_some());

    assert_eq!(send(&app, delete_request(id)).await.0, StatusCode::NO_CONTENT);
    assert!(store.snapshot().await.is_empty());
}

#[tokio::test]
async fn the_hub_token_cannot_dismiss_a_launched_desk() {
    let lost = terminal(TerminalStatus::Lost, None);
    let terminals = idle_terminals();
    insert(&terminals, &lost).await;
    let (app, store) = hub(terminals.clone());
    store.sync_desks(&terminals).await;

    let uri = format!("/api/v1/sessions/launch%3A{}", lost.meta.terminal_id);
    let response = send(&app, telemetry(Method::DELETE, &uri, "")).await;

    assert_eq!(response.0, StatusCode::CONFLICT);
    assert_eq!(store.snapshot().await.len(), 1);
}

#[tokio::test]
async fn events_cannot_set_control_mode() {
    let (app, store) = hub(idle_terminals());
    let id = Uuid::new_v4();
    let event = json!({
        "eventId": "e1",
        "sessionId": "s1",
        "hostId": "h1",
        "agentKind": "claude-code",
        "timestamp": "2026-01-01T00:00:00Z",
        "type": "session_start",
        "terminalId": id,
        "terminalStatus": "running",
        "payload": { "controlMode": "tmux", "terminalId": id, "terminalStatus": "running" },
    });

    let (status, body) =
        send(&app, telemetry(Method::POST, "/api/v1/events", &event.to_string())).await;

    assert_eq!(status, StatusCode::ACCEPTED);
    assert_eq!(body["controlMode"], "readonly");
    let session = &store.snapshot().await[0];
    assert_eq!(session.control_mode, ControlMode::Readonly);
    assert_eq!((&session.terminal_id, session.terminal_status), (&None, None));
}

#[tokio::test]
async fn a_late_event_of_a_removed_agent_is_accepted_but_ignored() {
    let mut claude = terminal(TerminalStatus::Running, Some(42));
    claude.meta.agent_kind = AgentKind::ClaudeCode;
    let terminals = idle_terminals();
    insert(&terminals, &claude).await;
    let (app, store) = hub(terminals.clone());
    store.sync_desks(&terminals).await;
    let event = |id: &str, pid: u32| {
        let event = json!({
            "eventId": id,
            "sessionId": "s1",
            "hostId": crate::hook::host_name(),
            "agentKind": "claude-code",
            "timestamp": chrono::Utc::now(),
            "type": "session_start",
            "payload": { "pid": pid },
        });
        telemetry(Method::POST, "/api/v1/events", &event.to_string())
    };
    let (_, linked) = send(&app, event("e1", 42)).await;
    assert_eq!(linked["terminalId"], claude.meta.terminal_id.to_string());
    forget(&terminals, claude.meta.terminal_id).await;
    store.sync_desks(&terminals).await;

    let late = send(&app, event("e2", 42)).await;
    assert_eq!(late, (StatusCode::ACCEPTED, serde_json::Value::Null));
    assert!(store.snapshot().await.is_empty());

    let (status, resumed) = send(&app, event("e3", 43)).await;
    assert_eq!((status, &resumed["pid"]), (StatusCode::ACCEPTED, &json!(43)));
}

/// The whole way: the agent finds the key in its environment, and the hub checks the header.
#[tokio::test]
async fn only_the_key_of_the_launch_links_a_claude_session() {
    let Some((server, terminals)) = setup() else {
        return;
    };
    let claude = server.dir.join("bin/claude");
    let saved = server.dir.join("claude-env");
    let file = saved.display();
    let script = format!("#!/bin/sh\nenv > {file}.new && mv {file}.new {file}; exec cat\n");
    std::fs::write(&claude, script).unwrap();
    std::fs::set_permissions(&claude, std::fs::Permissions::from_mode(0o755)).unwrap();
    let (app, store) = hub(terminals.clone());
    let id = launch(&app, "claude-code").await;
    let launched = terminals.get(id).await.unwrap();
    wait_until("the environment of the agent", async || saved.exists()).await;
    let environment = std::fs::read_to_string(&saved).unwrap();
    let name = format!("{}=", launch_key::VARIABLE);
    let key = environment.lines().find_map(|entry| entry.strip_prefix(&name)).unwrap();
    let event = |session_id: &str, key: Option<&str>| {
        let event = json!({
            "eventId": Uuid::new_v4(),
            "sessionId": session_id,
            "hostId": crate::hook::host_name(),
            "agentKind": "claude-code",
            "timestamp": chrono::Utc::now(),
            "type": "session_start",
            "payload": { "pid": launched.pid, "launchProof": launched.meta.key_hash },
        });
        let mut request = telemetry(Method::POST, "/api/v1/events", &event.to_string());
        if let Some(key) = key {
            request.headers_mut().insert(launch_key::HEADER, key.parse().unwrap());
        }
        request
    };

    let hash = serde_json::to_value(&launched.meta.key_hash).unwrap();
    for wrong in [None, hash.as_str()] {
        assert_eq!(send(&app, event("evil", wrong)).await.1["terminalId"], Value::Null);
    }
    let (_, linked) = send(&app, event("real", Some(key))).await;

    assert_eq!(linked["terminalId"], id.to_string());
    let shown = serde_json::to_string(&store.snapshot().await).unwrap();
    assert!(!shown.contains(key) && !shown.contains(hash.as_str().unwrap()));
}

#[derive(Clone, Default)]
struct Log(Arc<Mutex<Vec<u8>>>);

impl Write for Log {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.0.lock().unwrap().write(bytes)
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

impl Log {
    /// Removes and returns the lines so far.
    fn take(&self) -> Vec<String> {
        let bytes = std::mem::take(&mut *self.0.lock().unwrap());
        String::from_utf8(bytes).unwrap().lines().map(str::to_string).collect()
    }
}

/// Runs itself again, because `tracing` turns off a log call for the whole process if a test
/// without a subscriber reaches it first.
#[test]
fn the_audit_log_names_the_terminal_before_and_after() {
    if std::env::var_os(CHILD).is_some() {
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        return runtime.block_on(check_audit_log());
    }
    let test = "control::tests::desks::the_audit_log_names_the_terminal_before_and_after";
    let output = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", test])
        .env(CHILD, "1")
        .output()
        .unwrap();
    let stdout = String::from_utf8_lossy(&output.stdout);
    assert!(output.status.success(), "{stdout}");
    assert!(stdout.contains("1 passed"), "{stdout}");
}

async fn check_audit_log() {
    let Some((server, terminals)) = setup() else {
        return;
    };
    let log = Log::default();
    let writer = log.clone();
    let subscriber = tracing_subscriber::fmt()
        .with_ansi(false)
        .with_writer(move || writer.clone())
        .finish();
    // Everything runs on this thread, also the spawned work.
    let _guard = tracing::subscriber::set_default(subscriber);
    let (app, _) = hub(terminals);

    let id = launch(&app, "jas").await;
    let launched = log.take();
    send(&app, delete_request(id)).await;
    let removed = log.take();

    for (action, lines) in [("launch", launched), ("remove", removed)] {
        assert_eq!(lines.len(), 2, "{lines:?}");
        assert!(lines[0].contains("control requested"), "{lines:?}");
        assert!(lines[1].contains("control done"), "{lines:?}");
        for line in lines {
            assert!(line.contains(&format!("action=\"{action}\"")), "{line}");
            assert!(line.contains(&format!("terminal_id={id}")), "{line}");
            assert!(line.contains("agent_kind=Jas") && !line.contains(TOKEN), "{line}");
        }
    }

    // Both find the terminal, and one removes it first.
    let id = launch(&app, "jas").await;
    log.take();
    let answers = tokio::join!(send(&app, delete_request(id)), send(&app, delete_request(id)));
    let mut statuses = [answers.0 .0, answers.1 .0];
    statuses.sort();
    assert_eq!(statuses, [StatusCode::NO_CONTENT, StatusCode::NOT_FOUND]);
    let lines = log.take();
    let results = ["control requested", "control requested", "control done", "already removed"];
    for text in results {
        let count = lines.iter().filter(|line| line.contains(text)).count();
        assert_eq!(count, results.iter().filter(|other| **other == text).count(), "{lines:?}");
    }
    assert!(lines.iter().all(|line| line.contains(&format!("terminal_id={id}"))), "{lines:?}");

    // Nothing is left to find.
    assert_eq!(send(&app, delete_request(id)).await.0, StatusCode::NOT_FOUND);
    let lines = log.take();
    assert!(lines.len() == 1 && lines[0].contains("already removed"), "{lines:?}");
    assert!(lines[0].contains(&format!("terminal_id={id}")), "{lines:?}");

    let (broken, _) = hub(registry(&server, broken_tmux()));
    send(&broken, launch_request("jas", "~")).await;
    let lines = log.take();
    let id_of = |line: &str| line.split("terminal_id=").nth(1).unwrap()[..36].to_string();
    assert_eq!(id_of(&lines[0]), id_of(lines.last().unwrap()), "{lines:?}");
}
