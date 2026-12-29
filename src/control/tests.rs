//! Requests go through `build_router`, so the `Origin` guard and its order are covered too.
//! Agents are fake programs; see `terminal::tests::setup`.

use std::fs;
use std::process::Command;
use std::time::{Duration, Instant};

use axum::body::Body;
use axum::http::{Method, Request};
use serde_json::{json, Value};
use tower::ServiceExt;
use uuid::Uuid;

use super::*;
use crate::model::AgentKind;
use crate::process::is_running;
use crate::server::{build_router, AppState};
use crate::terminal::tests::{broken_tmux, insert, registry, setup, terminal};
use crate::terminal::tmux::Tmux;
use crate::terminal::{TerminalStatus, MAX_TERMINALS};

mod desks;
mod guard;
mod second_launch;

const TOKEN: &str = "control-token-0123456789";
const HOST: &str = "127.0.0.1:4517";
const WAIT_LIMIT: Duration = Duration::from_secs(10);
/// Set for the child process of a test that runs itself again.
const CHILD: &str = "DESKLOFT_TEST_CONTROL_CHILD";

/// For tests that launch nothing. No tmux server has this name.
fn idle_terminals() -> Terminals {
    Terminals::new(Tmux::new(format!("deskloft-test-{}", Uuid::new_v4())))
}

fn app_with(control: Option<Control>, hub_token: Option<&str>, store: LabStore) -> Router {
    let auth_token = hub_token.map(str::to_string);
    build_router(AppState { store, auth_token, control }, None)
}

fn app(terminals: Terminals) -> Router {
    let control = Control::new(terminals, TOKEN.into());
    app_with(Some(control), None, LabStore::new(false))
}

fn request(method: Method, uri: &str, headers: &[(&str, &str)], body: &str) -> Request<Body> {
    let mut request = Request::builder().method(method).uri(uri);
    for (name, value) in headers {
        request = request.header(*name, *value);
    }
    request.body(Body::from(body.to_string())).unwrap()
}

/// A valid request, unless the body or path is wrong.
fn authorized(method: Method, uri: &str, body: &str) -> Request<Body> {
    let bearer = format!("Bearer {TOKEN}");
    let headers = [
        ("host", HOST),
        ("authorization", bearer.as_str()),
        ("content-type", "application/json"),
    ];
    request(method, uri, &headers, body)
}

fn launch_request(kind: &str, folder: &str) -> Request<Body> {
    let body = json!({ "agentKind": kind, "workspacePath": folder }).to_string();
    authorized(Method::POST, "/api/v1/terminals", &body)
}

fn delete_request(id: impl std::fmt::Display) -> Request<Body> {
    authorized(Method::DELETE, &format!("/api/v1/terminals/{id}"), "")
}

/// The status and the JSON body, or `Null` for any other body.
async fn send(app: &Router, request: Request<Body>) -> (StatusCode, Value) {
    let response = app.clone().oneshot(request).await.unwrap();
    let status = response.status();
    let bytes = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
    (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

fn assert_error(response: &(StatusCode, Value), status: StatusCode, message: &str) {
    assert_eq!(response.0, status, "{response:?}");
    let error = response.1["error"].as_str().unwrap_or_default();
    assert!(!error.is_empty() && error.contains(message), "{response:?}");
}

async fn wait_until(what: &str, mut ready: impl AsyncFnMut() -> bool) {
    let deadline = Instant::now() + WAIT_LIMIT;
    while !ready().await {
        assert!(Instant::now() < deadline, "timed out: {what}");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

#[tokio::test]
async fn launch_reports_bad_input() {
    let Some((server, terminals)) = setup() else {
        return;
    };
    let app_ok = app(terminals.clone());
    let file = server.dir.join("bin/pi");
    for (kind, folder, message) in [
        ("custom", "/", "agent"),
        ("claude-code", "/", "agent"),
        ("pi-agent", "/missing-folder", "Folder not found"),
        ("pi-agent", "relative", "Folder not found"),
        ("pi-agent", "\0", "Folder not found"),
        ("pi-agent", file.to_str().unwrap(), "file"),
    ] {
        let response = send(&app_ok, launch_request(kind, folder)).await;
        assert_error(&response, StatusCode::BAD_REQUEST, message);
    }

    let broken = app(registry(&server, broken_tmux()));
    let response = send(&broken, launch_request("pi-agent", "~")).await;
    assert_error(&response, StatusCode::INTERNAL_SERVER_ERROR, "tmux failed");
    assert!(!response.1.to_string().contains(TOKEN));

    for _ in 0..MAX_TERMINALS {
        insert(&terminals, &terminal(TerminalStatus::Lost, None)).await;
    }
    let response = send(&app_ok, launch_request("pi-agent", "~")).await;
    assert_error(&response, StatusCode::CONFLICT, "Too many terminals");
    assert!(server.panes().is_empty());
}

#[tokio::test]
async fn control_refuses_malformed_bodies() {
    let app = app(idle_terminals());
    let post = |body: &str| authorized(Method::POST, "/api/v1/terminals", body);
    let no_folder = r#"{"agentKind":"pi-agent"}"#;
    let unknown_kind = r#"{"agentKind":"sh","workspacePath":"/"}"#;
    for body in ["", "{", "[]", no_folder, unknown_kind] {
        assert_error(&send(&app, post(body)).await, StatusCode::BAD_REQUEST, "");
    }

    let mut no_type = post(r#"{"agentKind":"custom","workspacePath":"/"}"#);
    no_type.headers_mut().remove("content-type");
    let response = send(&app, no_type).await;
    assert_error(&response, StatusCode::UNSUPPORTED_MEDIA_TYPE, "");

    let long = json!({ "agentKind": "custom", "workspacePath": "x".repeat(16 * 1024) });
    let response = send(&app, post(&long.to_string())).await;
    assert_error(&response, StatusCode::PAYLOAD_TOO_LARGE, "");
}

#[tokio::test]
async fn unknown_request_fields_are_refused() {
    let Some((server, terminals)) = setup() else {
        return;
    };
    let app = app(terminals);
    let body = json!({ "agentKind": "pi-agent", "workspacePath": "~", "argv": ["sh"] });
    let request = authorized(Method::POST, "/api/v1/terminals", &body.to_string());
    assert_error(&send(&app, request).await, StatusCode::BAD_REQUEST, "");
    assert!(server.panes().is_empty());
}

#[tokio::test]
async fn control_launches_and_removes_an_agent() {
    let Some((server, terminals)) = setup() else {
        return;
    };
    let app = app(terminals.clone());

    let (status, body) = send(&app, launch_request("pi-agent", "~")).await;

    assert_eq!(status, StatusCode::CREATED, "{body}");
    let id: Uuid = body["terminalId"].as_str().unwrap().parse().unwrap();
    let attach = server.tmux.attach_hint(id);
    assert_eq!(body, json!({ "terminalId": id, "attachCommand": attach }));
    let (_, second) = send(&app, launch_request("jas", "~")).await;
    let (_, info) = send(&app, authorized(Method::GET, "/api/v1/control", "")).await;
    assert_eq!(info["terminals"], json!([body, second]));
    let launched = terminals.get(id).await.unwrap();
    assert_eq!(launched.meta.agent_kind, AgentKind::PiAgent);
    assert_eq!(launched.meta.workspace, server.dir);

    assert_eq!(send(&app, delete_request(id)).await, (StatusCode::NO_CONTENT, Value::Null));
    assert_eq!(is_running(launched.pid.unwrap()), Some(false));
    let (_, info) = send(&app, authorized(Method::GET, "/api/v1/control", "")).await;
    assert_eq!(info["terminals"], json!([second]));
    for id in [id.to_string(), Uuid::new_v4().to_string(), "not-an-id".into(), "%ff".into()] {
        assert_error(&send(&app, delete_request(id)).await, StatusCode::NOT_FOUND, "");
    }
}

#[tokio::test]
async fn control_reports_a_failed_removal() {
    let Some((server, _)) = setup() else {
        return;
    };
    let terminals = registry(&server, broken_tmux());
    let lost = terminal(TerminalStatus::Lost, None);
    insert(&terminals, &lost).await;
    let id = lost.meta.terminal_id;

    let response = send(&app(terminals.clone()), delete_request(id)).await;

    assert_error(&response, StatusCode::INTERNAL_SERVER_ERROR, "tmux failed");
    assert!(terminals.get(id).await.is_some());
}

#[tokio::test]
async fn control_finishes_work_of_dropped_requests() {
    let Some((server, terminals)) = setup() else {
        return;
    };
    let app = app(terminals.clone());
    // Polled once and then dropped, like a request whose client went away.
    let start = async |request| {
        let response = tokio::time::timeout(Duration::ZERO, app.clone().oneshot(request)).await;
        assert!(response.is_err(), "answered at once");
    };

    start(launch_request("jas", "~")).await;
    wait_until("the launch", async || !server.panes().is_empty()).await;
    let id = server.panes()[0].meta.terminal_id;
    wait_until("the new terminal", async || terminals.get(id).await.is_some()).await;

    start(delete_request(id)).await;
    wait_until("the removal", async || terminals.get(id).await.is_none()).await;
    assert!(server.panes().is_empty());
}

/// Runs itself again without tmux on the `PATH`.
#[test]
fn control_without_tmux() {
    if std::env::var_os(CHILD).is_some() {
        let runtime = tokio::runtime::Runtime::new().unwrap();
        return runtime.block_on(check_without_tmux());
    }
    let output = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "control::tests::control_without_tmux"])
        .env(CHILD, "1")
        .env("PATH", "/nonexistent")
        .output()
        .unwrap();
    let stdout = String::from_utf8_lossy(&output.stdout);
    assert!(output.status.success(), "{stdout}");
    assert!(stdout.contains("1 passed"), "{stdout}");
}

async fn check_without_tmux() {
    let terminals = idle_terminals();
    let lost = terminal(TerminalStatus::Lost, None);
    insert(&terminals, &lost).await;
    let app = app(terminals.clone());

    let response = send(&app, authorized(Method::GET, "/api/v1/control", "")).await;
    let id = lost.meta.terminal_id;
    let attach = terminals.tmux().attach_hint(id);
    let expected = json!({
        "tmux": false,
        "agents": [],
        "recentFolders": [],
        "terminals": [{ "terminalId": id, "attachCommand": attach }],
    });
    assert_eq!(response, (StatusCode::OK, expected));
    let response = send(&app, launch_request("pi-agent", "/")).await;
    assert_error(&response, StatusCode::SERVICE_UNAVAILABLE, "tmux");
    let response = send(&app, delete_request(lost.meta.terminal_id)).await;
    assert_error(&response, StatusCode::SERVICE_UNAVAILABLE, "tmux");
}

async fn report_workspace(store: &LabStore, second: u32, folder: &str) {
    let event = json!({
        "eventId": "e1",
        "sessionId": format!("s{second}"),
        "hostId": "h1",
        "agentKind": "claude-code",
        "timestamp": format!("2026-01-01T00:00:{second:02}Z"),
        "type": "session_start",
        "payload": { "workspacePath": folder },
    });
    store.ingest(serde_json::from_value(event).unwrap()).await;
}

#[tokio::test]
async fn recent_folders_skip_missing_ones() {
    let Some((server, terminals)) = setup() else {
        return;
    };
    let folder = |name: &str| {
        fs::create_dir(server.dir.join(name)).unwrap();
        server.dir.join(name).to_str().unwrap().to_string()
    };
    let (old, new) = (folder("old"), folder("new"));
    fs::create_dir(server.dir.join("home-repo")).unwrap();
    let file = server.dir.join("bin/pi");
    let store = LabStore::new(false);
    for (second, path) in [
        (4, old.as_str()),
        (9, new.as_str()),
        (1, new.as_str()),
        (8, "/missing-folder"),
        (7, file.to_str().unwrap()),
        (6, "~/home-repo"),
        (5, "home-repo"),
    ] {
        report_workspace(&store, second, path).await;
    }
    let app = app_with(Some(Control::new(terminals, TOKEN.into())), None, store.clone());

    let (status, body) = send(&app, authorized(Method::GET, "/api/v1/control", "")).await;

    assert_eq!(status, StatusCode::OK);
    let expected = json!({
        "tmux": true,
        "agents": ["codex", "pi-agent", "jas"],
        "recentFolders": [new, "~/home-repo", old],
        "terminals": [],
    });
    assert_eq!(body, expected);

    for second in 10..35 {
        report_workspace(&store, second, &folder(&format!("many-{second}"))).await;
    }
    let (_, body) = send(&app, authorized(Method::GET, "/api/v1/control", "")).await;
    let folders = body["recentFolders"].as_array().unwrap();
    assert_eq!(folders.len(), 20);
    assert!(folders[0].as_str().unwrap().ends_with("many-34"));
}

#[test]
fn generates_or_checks_the_token() {
    for unset in [None, Some(String::new())] {
        let (first, generated) = control_token(unset.clone()).unwrap();
        assert!(generated);
        assert_eq!(first.len(), 64);
        assert!(first.bytes().all(|byte| byte.is_ascii_hexdigit()));
        assert_ne!(control_token(unset).unwrap().0, first);
    }

    let shortest = "0123456789abcde~";
    let given = control_token(Some(shortest.into()));
    assert_eq!(given, Ok((shortest.to_string(), false)));

    for refused in [
        "0123456789abcde",
        "                ",
        "0123456789 abcdef",
        "0123456789abcdef\n",
        "0123456789abcdéf",
        "0123456789abcdef\u{7f}",
    ] {
        let error = control_token(Some(refused.into())).unwrap_err();
        assert!(error.contains("DESKLOFT_CONTROL_TOKEN"), "{error}");
        assert!(!error.contains(refused), "{error}");
    }
}

#[test]
fn control_debug_hides_the_token() {
    let control = Control::new(idle_terminals(), TOKEN.into());
    assert!(!format!("{control:?}").contains(TOKEN));
}
