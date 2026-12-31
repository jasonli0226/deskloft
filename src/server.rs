use std::time::Duration;

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{DefaultBodyLimit, Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::middleware;
use axum::response::IntoResponse;
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use futures_util::{SinkExt, StreamExt};
use serde::Serialize;
use tokio::sync::broadcast::{self, error::RecvError};
use tokio::time::{interval, Interval, MissedTickBehavior};
use tower_http::services::ServeDir;

use crate::auth;
use crate::control::{control_router, Control};
use crate::framing::forbid_framing;
use crate::launch_key::LaunchKey;
use crate::model::{AgentEvent, AgentKind, AgentSession, ServerMessage};
use crate::origin::{guard_origin, is_direct_and_local};
use crate::sources::SourceHealth;
use crate::state::{Dismissal, LabStore};

/// Events carry short summaries only, so real ones stay far below this.
const MAX_EVENT_BYTES: usize = 256 * 1024;
const SOCKET_PROTOCOL: &str = "deskloft.v1";
/// Followed by the hub token in hex; see `auth::offers_token`.
const TOKEN_PROTOCOL_PREFIX: &str = "deskloft.token.";
/// The page takes the hub for lost after three of these without any message. Must match
/// `HEARTBEAT_INTERVAL_MS` in `web/src/silenceWatch.ts`.
const HEARTBEAT_INTERVAL: Duration = Duration::from_secs(10);

#[derive(Clone)]
pub struct AppState {
    pub store: LabStore,
    pub auth_token: Option<String>,
    /// `None` unless the hub runs with `--control`.
    pub control: Option<Control>,
}

#[derive(Serialize)]
struct HealthResponse {
    status: &'static str,
    demo_mode: bool,
    /// Left out for callers without the token.
    #[serde(skip_serializing_if = "Option::is_none")]
    active_sessions: Option<usize>,
    /// Left out for callers without the token.
    #[serde(skip_serializing_if = "Option::is_none")]
    sources: Option<Vec<SourceHealth>>,
    /// When the last Claude Code hook came in. Left out if there was none since the start.
    #[serde(skip_serializing_if = "Option::is_none")]
    last_hook_at: Option<DateTime<Utc>>,
}

pub fn build_router(state: AppState, static_dir: Option<String>) -> Router {
    let token_required = state.auth_token.is_some();
    let control = state
        .control
        .clone()
        .map(|control| control_router(control, state.store.clone()));
    let api = Router::new()
        .route("/api/v1/health", get(health_handler))
        .route("/api/v1/state", get(state_handler))
        .route("/api/v1/sessions/{id}", delete(delete_session_handler))
        .route("/api/v1/events", post(ingest_handler).layer(DefaultBodyLimit::max(MAX_EVENT_BYTES)))
        .route("/ws", get(ws_handler))
        .with_state(state)
        .merge(control.unwrap_or_default());

    let router = if let Some(dir) = static_dir {
        api.fallback_service(ServeDir::new(dir))
    } else {
        api
    };

    router
        .layer(middleware::from_fn_with_state(token_required, guard_origin))
        .layer(middleware::map_response(forbid_framing))
}

fn is_authorized(expected: Option<&str>, headers: &HeaderMap) -> bool {
    expected.is_none_or(|secret| auth::has_bearer(headers, secret))
}

fn is_socket_authorized(expected: Option<&str>, headers: &HeaderMap) -> bool {
    is_authorized(expected, headers)
        || expected.is_some_and(|secret| auth::offers_token(headers, TOKEN_PROTOCOL_PREFIX, secret))
}

async fn health_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Json<HealthResponse> {
    let sources = state.store.sources.health(Utc::now());
    let status = if sources.iter().all(|source| source.ok) { "ok" } else { "degraded" };
    let demo_mode = state.store.demo_mode();
    if !is_authorized(state.auth_token.as_deref(), &headers) {
        return Json(HealthResponse {
            status,
            demo_mode,
            active_sessions: None,
            sources: None,
            last_hook_at: None,
        });
    }
    Json(HealthResponse {
        status,
        demo_mode,
        active_sessions: Some(state.store.snapshot().await.len()),
        sources: Some(sources),
        last_hook_at: state.store.sources.last_hook_at(),
    })
}

async fn state_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Vec<AgentSession>>, StatusCode> {
    if !is_authorized(state.auth_token.as_deref(), &headers) {
        return Err(StatusCode::UNAUTHORIZED);
    }
    let sessions = state.store.snapshot().await;
    if is_direct_and_local(&headers) {
        return Ok(Json(sessions));
    }
    Ok(Json(sessions.into_iter().map(AgentSession::without_local_details).collect()))
}

async fn delete_session_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(session_id): Path<String>,
) -> StatusCode {
    if !is_authorized(state.auth_token.as_deref(), &headers) {
        return StatusCode::UNAUTHORIZED;
    }
    match state.store.remove_session(&session_id).await {
        Dismissal::Removed => StatusCode::NO_CONTENT,
        Dismissal::NotFound => StatusCode::NOT_FOUND,
        // This route needs only the hub token, so it must not hide a running agent.
        Dismissal::HasTerminal => StatusCode::CONFLICT,
    }
}

/// Answers with the session, or `null` if the event was ignored.
async fn ingest_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(mut event): Json<AgentEvent>,
) -> Result<(StatusCode, Json<Option<AgentSession>>), StatusCode> {
    if !is_authorized(state.auth_token.as_deref(), &headers) {
        return Err(StatusCode::UNAUTHORIZED);
    }
    if event.agent_kind == AgentKind::ClaudeCode {
        state.store.sources.hook_received();
    }
    // Only the hub decides which sessions it can control.
    event.payload.control_mode = None;
    event.payload.launch_proof = LaunchKey::from_headers(&headers).map(|key| key.hash());
    event.payload.from_client = true;
    let mut session = state.store.ingest(event).await;
    if !is_direct_and_local(&headers) {
        session = session.map(AgentSession::without_local_details);
    }
    Ok((StatusCode::ACCEPTED, Json(session)))
}

async fn ws_handler(
    ws: WebSocketUpgrade,
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<impl IntoResponse, StatusCode> {
    if !is_socket_authorized(state.auth_token.as_deref(), &headers) {
        return Err(StatusCode::UNAUTHORIZED);
    }

    let with_details = is_direct_and_local(&headers);
    Ok(ws
        .protocols([SOCKET_PROTOCOL])
        .on_upgrade(move |socket| handle_socket(socket, state.store, with_details)))
}

async fn snapshot_message(store: &LabStore) -> ServerMessage {
    ServerMessage::Snapshot {
        sessions: store.snapshot().await,
        demo_mode: store.demo_mode(),
    }
}

/// The first heartbeat is due at once: it tells the page that this hub sends them.
fn heartbeats() -> Interval {
    let mut heartbeats = interval(HEARTBEAT_INTERVAL);
    heartbeats.set_missed_tick_behavior(MissedTickBehavior::Delay);
    heartbeats
}

/// Returns the next message to forward to a client, or `None` once the store is gone.
/// A client that fell behind is resubscribed and resynced with a full snapshot.
async fn next_message(
    rx: &mut broadcast::Receiver<ServerMessage>,
    heartbeats: &mut Interval,
    store: &LabStore,
) -> Option<ServerMessage> {
    let received = tokio::select! {
        received = rx.recv() => received,
        _ = heartbeats.tick() => return Some(ServerMessage::Heartbeat),
    };
    match received {
        Ok(msg) => Some(msg),
        Err(RecvError::Lagged(skipped)) => {
            tracing::warn!(skipped, "WebSocket client lagged; resyncing");
            *rx = store.subscribe();
            Some(snapshot_message(store).await)
        }
        Err(RecvError::Closed) => None,
    }
}

fn encode_message(message: ServerMessage, with_details: bool) -> serde_json::Result<String> {
    let message = if with_details { message } else { message.without_local_details() };
    serde_json::to_string(&message)
}

/// `with_details` is false for clients that are not on this machine.
async fn handle_socket(socket: WebSocket, store: LabStore, with_details: bool) {
    let (mut sender, mut receiver) = socket.split();

    // Subscribe before the snapshot so no update falls between the two.
    let mut rx = store.subscribe();
    let snapshot = snapshot_message(&store).await;
    if let Ok(payload) = encode_message(snapshot, with_details) {
        if sender.send(Message::Text(payload.into())).await.is_err() {
            return;
        }
    }

    let send_task = tokio::spawn(async move {
        let mut heartbeats = heartbeats();
        while let Some(msg) = next_message(&mut rx, &mut heartbeats, &store).await {
            if let Ok(payload) = encode_message(msg, with_details) {
                if sender.send(Message::Text(payload.into())).await.is_err() {
                    break;
                }
            }
        }
    });

    // Drain incoming control/ping frames until client disconnects.
    while let Some(Ok(frame)) = receiver.next().await {
        if matches!(frame, Message::Close(_)) {
            break;
        }
    }

    send_task.abort();
}

#[cfg(test)]
mod tests {
    use axum::body::Body;
    use axum::http::{header, Request};
    use tower::ServiceExt;

    use super::*;

    #[tokio::test]
    async fn enforces_bearer_token_when_configured() {
        let app = build_router(
            AppState {
                store: LabStore::new(false),
                auth_token: Some("secret-token".into()),
                control: None,
            },
            None,
        );

        let unauthorized = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/state")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(unauthorized.status(), StatusCode::UNAUTHORIZED);

        let authorized = app
            .oneshot(
                Request::builder()
                    .uri("/api/v1/state")
                    .header(header::AUTHORIZATION, "Bearer secret-token")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(authorized.status(), StatusCode::OK);
    }

    async fn status_for(token: Option<&str>, uri: &str, headers: &[(&str, &str)]) -> StatusCode {
        let app = build_router(
            AppState {
                store: LabStore::new(false),
                auth_token: token.map(str::to_string),
                control: None,
            },
            None,
        );
        let mut request = Request::builder().uri(uri);
        for (name, value) in headers {
            request = request.header(*name, *value);
        }
        app.oneshot(request.body(Body::empty()).unwrap())
            .await
            .unwrap()
            .status()
    }

    #[tokio::test]
    async fn rejects_cross_origin_requests() {
        for origin in ["https://evil.example", "http://localhost:9999", "null"] {
            for uri in ["/api/v1/state", "/ws"] {
                let headers = [("host", "127.0.0.1:4517"), ("origin", origin)];
                let status = status_for(None, uri, &headers).await;
                assert_eq!(status, StatusCode::FORBIDDEN, "{origin} {uri}");
            }
        }
    }

    #[tokio::test]
    async fn rejects_non_loopback_host_without_token() {
        for host in ["evil.example:4517", "127.0.0.1.evil.example", "localhost.evil.example"] {
            let status = status_for(None, "/api/v1/state", &[("host", host)]).await;
            assert_eq!(status, StatusCode::FORBIDDEN, "{host}");
        }
    }

    #[tokio::test]
    async fn allows_loopback_hosts_and_same_origin() {
        for host in ["127.0.0.1:4517", "127.0.0.1:5173", "localhost:5173", "[::1]:4517", "localhost"] {
            let origin = format!("http://{host}");
            let headers = [("host", host), ("origin", origin.as_str())];
            let status = status_for(None, "/api/v1/state", &headers).await;
            assert_eq!(status, StatusCode::OK, "{host}");
        }
    }

    #[tokio::test]
    async fn allows_lan_host_with_token() {
        let headers = [
            ("host", "192.168.1.10:4517"),
            ("origin", "http://192.168.1.10:4517"),
            ("authorization", "Bearer secret-token"),
        ];
        let status = status_for(Some("secret-token"), "/api/v1/state", &headers).await;
        assert_eq!(status, StatusCode::OK);
    }

    #[tokio::test]
    async fn lagged_client_is_resynced_with_snapshot() {
        const MORE_THAN_CHANNEL_CAPACITY: usize = 300;
        let store = LabStore::new(false);
        let mut rx = store.subscribe();
        for i in 0..MORE_THAN_CHANNEL_CAPACITY {
            let event = serde_json::from_value(serde_json::json!({
                "eventId": format!("e{i}"),
                "sessionId": "s1",
                "hostId": "h1",
                "agentKind": "claude-code",
                "timestamp": "2026-01-01T00:00:00Z",
                "type": "tool_start",
            }))
            .unwrap();
            store.ingest(event).await;
        }

        let mut heartbeats = heartbeats();
        heartbeats.tick().await;
        let Some(ServerMessage::Snapshot { sessions, .. }) =
            next_message(&mut rx, &mut heartbeats, &store).await
        else {
            panic!("expected a snapshot after lagging");
        };
        assert_eq!(
            sessions[0].metrics.tool_calls,
            MORE_THAN_CHANNEL_CAPACITY as u64
        );
        // Stale buffered upserts must not roll the client back after the snapshot.
        assert!(rx.is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn quiet_and_busy_clients_get_heartbeats_at_the_interval() {
        let store = LabStore::new(false);
        let mut rx = store.subscribe();
        let mut heartbeats = heartbeats();
        let start = tokio::time::Instant::now();
        for beat in 0..3 {
            let message = next_message(&mut rx, &mut heartbeats, &store).await;
            assert!(matches!(message, Some(ServerMessage::Heartbeat)), "{message:?}");
            assert_eq!(start.elapsed(), HEARTBEAT_INTERVAL * beat);

            store.ingest(serde_json::from_value(failed_command()).unwrap()).await;
            store.remove_session("s1").await;
            while !rx.is_empty() {
                let message = next_message(&mut rx, &mut heartbeats, &store).await;
                assert!(!matches!(message, Some(ServerMessage::Heartbeat)), "{message:?}");
            }
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_blocked_client_gets_no_burst_of_heartbeats() {
        let store = LabStore::new(false);
        let mut rx = store.subscribe();
        let mut heartbeats = heartbeats();
        next_message(&mut rx, &mut heartbeats, &store).await;
        tokio::time::advance(HEARTBEAT_INTERVAL * 5).await;
        next_message(&mut rx, &mut heartbeats, &store).await;
        let start = tokio::time::Instant::now();
        next_message(&mut rx, &mut heartbeats, &store).await;
        assert_eq!(start.elapsed(), HEARTBEAT_INTERVAL);
    }

    async fn health_body(token: Option<&str>, auth: Option<&str>) -> serde_json::Value {
        let state = AppState {
            store: LabStore::new(false),
            auth_token: token.map(str::to_string),
            control: None,
        };
        let mut request = Request::builder()
            .uri("/api/v1/health")
            .header("host", "127.0.0.1:4517");
        if let Some(auth) = auth {
            request = request.header(header::AUTHORIZATION, auth);
        }
        let response = build_router(state, None)
            .oneshot(request.body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let bytes = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        serde_json::from_slice(&bytes).unwrap()
    }

    #[tokio::test]
    async fn health_hides_session_count_from_unauthenticated_callers() {
        let anonymous = health_body(Some("secret-token"), None).await;
        assert_eq!(anonymous["status"], "ok");
        assert!(anonymous.get("active_sessions").is_none());

        let authorized = health_body(Some("secret-token"), Some("Bearer secret-token")).await;
        assert_eq!(authorized["active_sessions"], 0);
        assert_eq!(health_body(None, None).await["active_sessions"], 0);
    }

    #[tokio::test]
    async fn health_reports_sources_and_the_last_hook() {
        let store = LabStore::new(false);
        store.sources.register("Codex").polled();
        store.sources.register("Pi").failed();
        let state =
            AppState { store, auth_token: Some("secret-token".into()), control: None };
        let app = build_router(state, None);
        let health = |auth: Option<&'static str>| {
            let request = Request::get("/api/v1/health").header("host", "127.0.0.1:4517");
            let request = match auth {
                Some(auth) => request.header(header::AUTHORIZATION, auth),
                None => request,
            };
            let app = app.clone();
            async move {
                let response = app.oneshot(request.body(Body::empty()).unwrap()).await.unwrap();
                let bytes = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
                serde_json::from_slice::<serde_json::Value>(&bytes).unwrap()
            }
        };
        let auth = Some("Bearer secret-token");

        let anonymous = health(None).await;
        assert_eq!(anonymous["status"], "degraded");
        assert!(anonymous.get("sources").is_none());
        let before = health(auth).await;
        assert_eq!(before["sources"][0]["name"], "Codex");
        assert_eq!(before["sources"][0]["ok"], true);
        assert!(before["sources"][0]["last_poll_at"].is_string());
        assert_eq!(before["sources"][1]["ok"], false);
        assert!(before.get("last_hook_at").is_none());

        for (kind, counts) in [("custom", false), ("claude-code", true)] {
            let mut event = failed_command();
            event["agentKind"] = kind.into();
            let request = Request::post("/api/v1/events")
                .header("host", "127.0.0.1:4517")
                .header("content-type", "application/json")
                .header(header::AUTHORIZATION, "Bearer secret-token")
                .body(Body::from(event.to_string()))
                .unwrap();
            app.clone().oneshot(request).await.unwrap();
            assert_eq!(health(auth).await.get("last_hook_at").is_some(), counts, "{kind}");
        }
        assert!(health(None).await.get("last_hook_at").is_none());
    }

    #[tokio::test]
    async fn rejects_tokens_that_only_partly_match() {
        for token in ["", "secret", "secret-tokem", "secret-token-longer"] {
            let auth = format!("Bearer {token}");
            let headers = [("host", "127.0.0.1:4517"), ("authorization", auth.as_str())];
            let status = status_for(Some("secret-token"), "/api/v1/state", &headers).await;
            assert_eq!(status, StatusCode::UNAUTHORIZED, "{token}");
        }
    }

    #[tokio::test]
    async fn origin_scheme_must_match_the_served_scheme() {
        let host = ("host", "127.0.0.1:4517");
        let https = ("origin", "https://127.0.0.1:4517");
        let http = ("origin", "http://127.0.0.1:4517");
        let tls_proxy = ("x-forwarded-proto", "https");

        let status = status_for(None, "/api/v1/state", &[host, https]).await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        let status = status_for(None, "/api/v1/state", &[host, https, tls_proxy]).await;
        assert_eq!(status, StatusCode::OK);
        let status = status_for(None, "/api/v1/state", &[host, http, tls_proxy]).await;
        assert_eq!(status, StatusCode::FORBIDDEN);
    }

    #[tokio::test]
    async fn chained_proxies_use_the_scheme_the_browser_used() {
        for (proto, expected) in [
            ("https,http", StatusCode::OK),
            ("https , http", StatusCode::OK),
            ("http,https", StatusCode::FORBIDDEN),
        ] {
            let headers = [
                ("host", "127.0.0.1:4517"),
                ("origin", "https://127.0.0.1:4517"),
                ("x-forwarded-proto", proto),
            ];
            let status = status_for(None, "/api/v1/state", &headers).await;
            assert_eq!(status, expected, "{proto}");
        }
    }

    #[tokio::test]
    async fn rejects_oversized_event_bodies() {
        const OVER_LIMIT: usize = 256 * 1024 + 1;
        let app = build_router(
            AppState { store: LabStore::new(false), auth_token: None, control: None },
            None,
        );
        let request = Request::post("/api/v1/events")
            .header("host", "127.0.0.1:4517")
            .header("content-type", "application/json")
            .body(Body::from(" ".repeat(OVER_LIMIT)))
            .unwrap();
        let status = app.oneshot(request).await.unwrap().status();
        assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
    }

    /// Opens a real socket, because the upgrade needs a live connection.
    async fn handshake(token: Option<&str>, path: &str, headers: &[&str]) -> String {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let state = AppState {
            store: LabStore::new(false),
            auth_token: token.map(str::to_string),
            control: None,
        };
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            axum::serve(listener, build_router(state, None)).await.unwrap();
        });
        let mut request = format!(
            "GET {path} HTTP/1.1\r\nHost: {address}\r\nConnection: Upgrade\r\n\
             Upgrade: websocket\r\nSec-WebSocket-Version: 13\r\n\
             Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n"
        );
        for header in headers {
            request.push_str(&format!("{header}\r\n"));
        }
        request.push_str("\r\n");
        let mut stream = tokio::net::TcpStream::connect(address).await.unwrap();
        stream.write_all(request.as_bytes()).await.unwrap();
        let mut head = Vec::new();
        while !head.ends_with(b"\r\n\r\n") {
            head.push(stream.read_u8().await.unwrap());
        }
        server.abort();
        String::from_utf8(head).unwrap().to_ascii_lowercase()
    }

    #[tokio::test]
    async fn socket_takes_the_token_as_a_subprotocol() {
        // Hex of "t0k,en é", which could not be sent as a header value as it is.
        let offer = "Sec-WebSocket-Protocol: deskloft.v1, deskloft.token.74306b2c656e20c3a9";
        let response = handshake(Some("t0k,en é"), "/ws", &[offer]).await;
        assert!(response.starts_with("http/1.1 101"), "{response}");
        assert!(response.contains("sec-websocket-protocol: deskloft.v1\r\n"), "{response}");
        assert!(!response.contains("deskloft.token"), "{response}");
    }

    #[tokio::test]
    async fn socket_rejects_missing_wrong_and_url_tokens() {
        for (path, headers) in [
            ("/ws", vec![]),
            ("/ws", vec!["Sec-WebSocket-Protocol: deskloft.v1"]),
            ("/ws", vec!["Sec-WebSocket-Protocol: deskloft.v1, deskloft.token.00"]),
            ("/ws", vec!["Sec-WebSocket-Protocol: deskloft.v1, deskloft.token."]),
            ("/ws?token=t0k", vec![]),
        ] {
            let response = handshake(Some("t0k"), path, &headers).await;
            assert!(response.starts_with("http/1.1 401"), "{path} {headers:?} {response}");
        }
    }

    #[tokio::test]
    async fn socket_accepts_bearer_header_and_open_hubs() {
        let response = handshake(Some("t0k"), "/ws", &["Authorization: Bearer t0k"]).await;
        assert!(response.starts_with("http/1.1 101"), "{response}");
        let response = handshake(None, "/ws", &[]).await;
        assert!(response.starts_with("http/1.1 101"), "{response}");
    }

    #[tokio::test]
    async fn delete_session_removes_broadcasts_and_enforces_guards() {
        let store = LabStore::new(false);
        let event: AgentEvent = serde_json::from_value(serde_json::json!({
            "eventId": "e-del",
            "sessionId": "s1:sub1",
            "hostId": "h1",
            "agentKind": "claude-code",
            "timestamp": "2026-01-01T00:00:00Z",
            "type": "session_start",
        }))
        .unwrap();
        store.ingest(event).await;
        let mut rx = store.subscribe();

        let app = build_router(
            AppState {
                store: store.clone(),
                auth_token: Some("secret-token".into()),
                control: None,
            },
            None,
        );

        // Cross-origin rejected before auth.
        let cross_origin = app
            .clone()
            .oneshot(
                Request::delete("/api/v1/sessions/s1%3Asub1")
                    .header("host", "127.0.0.1:4517")
                    .header("origin", "https://evil.example")
                    .header(header::AUTHORIZATION, "Bearer secret-token")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(cross_origin.status(), StatusCode::FORBIDDEN);

        // Missing token rejected.
        let unauth = app
            .clone()
            .oneshot(
                Request::delete("/api/v1/sessions/s1%3Asub1")
                    .header("host", "127.0.0.1:4517")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED);

        // Authorized delete returns 204 and broadcasts session_removed.
        let ok = app
            .clone()
            .oneshot(
                Request::delete("/api/v1/sessions/s1%3Asub1")
                    .header("host", "127.0.0.1:4517")
                    .header(header::AUTHORIZATION, "Bearer secret-token")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(ok.status(), StatusCode::NO_CONTENT);
        assert!(store.snapshot().await.is_empty());
        assert!(matches!(
            rx.try_recv(),
            Ok(ServerMessage::SessionRemoved { session_id }) if session_id == "s1:sub1"
        ));

        // Second delete returns 404.
        let missing = app
            .oneshot(
                Request::delete("/api/v1/sessions/s1%3Asub1")
                    .header("host", "127.0.0.1:4517")
                    .header(header::AUTHORIZATION, "Bearer secret-token")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(missing.status(), StatusCode::NOT_FOUND);
    }

    const PROXIED: &[(&str, &str)] =
        &[("host", "loft.example.ts.net"), ("x-forwarded-proto", "https")];

    fn failed_command() -> serde_json::Value {
        serde_json::json!({
            "eventId": "e1", "sessionId": "s1", "hostId": "h1", "agentKind": "custom",
            "timestamp": "2026-01-01T00:00:00Z", "type": "error",
            "payload": {
                "toolName": "bash",
                "description": "Run the tests",
                "detail": "cargo test --offline",
                "errorMessage": "no such file",
            },
        })
    }

    fn assert_details(session: &serde_json::Value, shown: bool, context: &str) {
        let item = &session["recentActivity"][0];
        assert_eq!(item["description"], "Run the tests", "{context}");
        assert_eq!(item["detail"] == "cargo test --offline", shown, "{context}");
        assert_eq!(item["errorMessage"] == "no such file", shown, "{context}");
        assert_eq!(item.get("detail").is_some(), shown, "{context}");
        assert_eq!(item.get("errorMessage").is_some(), shown, "{context}");
    }

    #[tokio::test]
    async fn only_direct_local_requests_get_details() {
        let local = ("host", "127.0.0.1:4517");
        let cases: &[(&[(&str, &str)], bool)] = &[
            (&[local], true),
            (&[("host", "localhost:5173")], true),
            (&[("host", "192.168.1.10:4517")], false),
            (PROXIED, false),
            (&[local, ("x-forwarded-for", "100.64.0.2")], false),
            (&[local, ("forwarded", "for=100.64.0.2")], false),
            (&[], false),
        ];
        for (headers, shown) in cases {
            let app = build_router(
                AppState {
                    store: LabStore::new(false),
                    auth_token: Some("secret-token".into()),
                    control: None,
                },
                None,
            );
            for (method, uri, body) in [
                ("POST", "/api/v1/events", failed_command().to_string()),
                ("GET", "/api/v1/state", String::new()),
            ] {
                let mut request = Request::builder()
                    .method(method)
                    .uri(uri)
                    .header("content-type", "application/json")
                    .header(header::AUTHORIZATION, "Bearer secret-token");
                for (name, value) in *headers {
                    request = request.header(*name, *value);
                }
                let response = app.clone().oneshot(request.body(Body::from(body)).unwrap()).await;
                let body = response.unwrap().into_body();
                let bytes = axum::body::to_bytes(body, usize::MAX).await.unwrap();
                let answer: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
                let session = if answer.is_array() { &answer[0] } else { &answer };
                assert_details(session, *shown, &format!("{method} {headers:?}"));
            }
        }
    }

    #[tokio::test]
    async fn remote_requests_do_not_get_the_command_that_waits() {
        let mut event = failed_command();
        event["type"] = "approval_requested".into();
        for (host, shown) in [("127.0.0.1:4517", true), ("192.168.1.10:4517", false)] {
            let store = LabStore::new(false);
            store.ingest(serde_json::from_value(event.clone()).unwrap()).await;
            let token = Some("secret-token".into());
            let app = build_router(AppState { store, auth_token: token, control: None }, None);
            let request = Request::get("/api/v1/state")
                .header("host", host)
                .header(header::AUTHORIZATION, "Bearer secret-token");
            let response = app.oneshot(request.body(Body::empty()).unwrap()).await.unwrap();
            let bytes = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
            let sessions: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            let approval = &sessions[0]["approval"];
            assert_eq!(approval["description"], "Run the tests");
            assert_eq!(approval.get("detail").is_some(), shown, "{host}");
        }
    }

    #[tokio::test]
    async fn sockets_get_details_only_from_this_machine() {
        use tokio_tungstenite::tungstenite::client::IntoClientRequest;

        let store = LabStore::new(false);
        store.ingest(serde_json::from_value(failed_command()).unwrap()).await;
        let state = AppState {
            store: store.clone(),
            auth_token: Some("secret-token".into()),
            control: None,
        };
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            axum::serve(listener, build_router(state, None)).await.unwrap();
        });

        for (headers, shown) in [(&[][..], true), (PROXIED, false)] {
            let mut request = format!("ws://{address}/ws").into_client_request().unwrap();
            let fields = request.headers_mut();
            fields.insert(header::AUTHORIZATION, "Bearer secret-token".parse().unwrap());
            for (name, value) in headers {
                fields.insert(*name, value.parse().unwrap());
            }
            let stream = tokio::net::TcpStream::connect(address).await.unwrap();
            let (mut socket, _) = tokio_tungstenite::client_async(request, stream).await.unwrap();

            let snapshot = socket.next().await.unwrap().unwrap().into_text().unwrap();
            let snapshot: serde_json::Value = serde_json::from_str(&snapshot).unwrap();
            assert_details(&snapshot["sessions"][0], shown, "snapshot");

            let mut event: AgentEvent = serde_json::from_value(failed_command()).unwrap();
            event.event_id = format!("live-{shown}");
            store.ingest(event).await;
            // The first heartbeat and the update can come in any order.
            let mut frames = Vec::new();
            for _ in 0..2 {
                let frame = socket.next().await.unwrap().unwrap().into_text().unwrap();
                frames.push(serde_json::from_str::<serde_json::Value>(&frame).unwrap());
            }
            let heartbeat = serde_json::json!({ "kind": "heartbeat" });
            assert!(frames.contains(&heartbeat), "{frames:?}");
            let update = frames.iter().find(|frame| frame["kind"] == "session_upsert").unwrap();
            assert_details(&update["session"], shown, "update");
        }
        server.abort();
    }
}
