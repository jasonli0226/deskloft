use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::IntoResponse;
use axum::routing::{get, post};
use axum::{Json, Router};
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use tower_http::cors::{Any, CorsLayer};
use tower_http::services::ServeDir;

use crate::model::{AgentEvent, AgentSession, ServerMessage};
use crate::state::LabStore;

#[derive(Clone)]
pub struct AppState {
    pub store: LabStore,
    pub auth_token: Option<String>,
}

#[derive(Serialize)]
struct HealthResponse {
    status: &'static str,
    demo_mode: bool,
    active_sessions: usize,
}

#[derive(Deserialize)]
struct WsQuery {
    token: Option<String>,
}

pub fn build_router(state: AppState, static_dir: Option<String>) -> Router {
    let api = Router::new()
        .route("/api/v1/health", get(health_handler))
        .route("/api/v1/state", get(state_handler))
        .route("/api/v1/events", post(ingest_handler))
        .route("/ws", get(ws_handler))
        .with_state(state);

    let router = if let Some(dir) = static_dir {
        api.fallback_service(ServeDir::new(dir))
    } else {
        api
    };

    router.layer(
        CorsLayer::new()
            .allow_origin(Any)
            .allow_methods(Any)
            .allow_headers(Any),
    )
}

fn is_authorized(expected: Option<&str>, headers: &HeaderMap, query_token: Option<&str>) -> bool {
    let Some(secret) = expected else {
        return true;
    };

    if let Some(token) = query_token {
        if token == secret {
            return true;
        }
    }

    headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(|token| token == secret)
        .unwrap_or(false)
}

async fn health_handler(State(state): State<AppState>) -> Json<HealthResponse> {
    let sessions = state.store.snapshot().await;
    Json(HealthResponse {
        status: "ok",
        demo_mode: state.store.demo_mode(),
        active_sessions: sessions.len(),
    })
}

async fn state_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Vec<AgentSession>>, StatusCode> {
    if !is_authorized(state.auth_token.as_deref(), &headers, None) {
        return Err(StatusCode::UNAUTHORIZED);
    }
    Ok(Json(state.store.snapshot().await))
}

async fn ingest_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(event): Json<AgentEvent>,
) -> Result<(StatusCode, Json<AgentSession>), StatusCode> {
    if !is_authorized(state.auth_token.as_deref(), &headers, None) {
        return Err(StatusCode::UNAUTHORIZED);
    }
    let session = state.store.ingest(event).await;
    Ok((StatusCode::ACCEPTED, Json(session)))
}

async fn ws_handler(
    ws: WebSocketUpgrade,
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<WsQuery>,
) -> Result<impl IntoResponse, StatusCode> {
    if !is_authorized(
        state.auth_token.as_deref(),
        &headers,
        query.token.as_deref(),
    ) {
        return Err(StatusCode::UNAUTHORIZED);
    }

    Ok(ws.on_upgrade(move |socket| handle_socket(socket, state.store)))
}

async fn handle_socket(socket: WebSocket, store: LabStore) {
    let (mut sender, mut receiver) = socket.split();

    let snapshot = ServerMessage::Snapshot {
        sessions: store.snapshot().await,
        demo_mode: store.demo_mode(),
    };
    if let Ok(payload) = serde_json::to_string(&snapshot) {
        if sender.send(Message::Text(payload.into())).await.is_err() {
            return;
        }
    }

    let mut rx = store.subscribe();
    let send_task = tokio::spawn(async move {
        while let Ok(msg) = rx.recv().await {
            if let Ok(payload) = serde_json::to_string(&msg) {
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
    use axum::http::Request;
    use tower::ServiceExt;

    use super::*;

    #[tokio::test]
    async fn enforces_bearer_token_when_configured() {
        let app = build_router(
            AppState {
                store: LabStore::new(false),
                auth_token: Some("secret-token".into()),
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
}
