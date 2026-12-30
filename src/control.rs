//! The control API: launches and removes agents. It runs programs as the user, so it has its
//! own token and only answers requests made directly to this machine.

use std::collections::HashSet;
use std::fmt;
use std::future::Future;
use std::io;
use std::sync::Arc;

use axum::extract::rejection::{JsonRejection, PathRejection};
use axum::extract::ws::rejection::WebSocketUpgradeRejection;
use axum::extract::ws::WebSocketUpgrade;
use axum::extract::{DefaultBodyLimit, Path, Request, State};
use axum::http::{header, HeaderMap, Method, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tracing::{info, warn};
use uuid::Uuid;

use crate::auth;
use crate::control_socket::viewers::{Limits, Viewers};
use crate::control_socket::{self, PROTOCOL};
use crate::model::AgentKind;
use crate::origin::is_loopback;
use crate::state::LabStore;
use crate::terminal::launch::LaunchError;
use crate::terminal::{Terminal, Terminals};

const TOKEN_VARIABLE: &str = "DESKLOFT_CONTROL_TOKEN";
/// Where control routes live, with or without a further path.
const CONTROL_PATHS: [&str; 3] = ["/api/v1/control", "/api/v1/terminals", "/ws/terminals"];
const MIN_TOKEN_LENGTH: usize = 16;
/// Followed by the control token in hex; see `auth::offers_token`.
const TOKEN_PROTOCOL_PREFIX: &str = "deskloft.control.";
const MAX_REQUEST_BYTES: usize = 16 * 1024;
const MAX_RECENT_FOLDERS: usize = 20;

/// The launched terminals and the token that gives access to them.
#[derive(Clone)]
pub struct Control {
    pub terminals: Terminals,
    pub viewers: Viewers,
    token: Arc<str>,
}

impl Control {
    pub fn new(terminals: Terminals, token: String) -> Self {
        Self { terminals, viewers: Viewers::new(Limits::default()), token: token.into() }
    }

    fn is_authorized(&self, request: &Request) -> bool {
        let headers = request.headers();
        auth::has_bearer(headers, &self.token)
            || (is_websocket_upgrade(request)
                && auth::offers_token(headers, TOKEN_PROTOCOL_PREFIX, &self.token))
    }
}

/// Leaves out the token.
impl fmt::Debug for Control {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Control").finish_non_exhaustive()
    }
}

/// The token from the environment. A value that is not UTF-8 stays invalid for
/// `control_token`, instead of counting as unset.
pub fn token_from_env() -> Option<String> {
    std::env::var_os(TOKEN_VARIABLE).map(|value| value.to_string_lossy().into_owned())
}

/// Checks the given token, or generates one if it is unset or empty. Also returns whether it
/// was generated. Errors do not repeat the token.
pub fn control_token(from_env: Option<String>) -> Result<(String, bool), String> {
    let Some(token) = from_env.filter(|token| !token.is_empty()) else {
        let token = [Uuid::new_v4(), Uuid::new_v4()].map(|id| id.simple().to_string());
        return Ok((token.concat(), true));
    };
    if !token.bytes().all(|byte| byte.is_ascii_graphic()) {
        return Err(format!(
            "{TOKEN_VARIABLE} may only contain visible ASCII characters, without spaces"
        ));
    }
    if token.len() < MIN_TOKEN_LENGTH {
        return Err(format!("{TOKEN_VARIABLE} needs at least {MIN_TOKEN_LENGTH} characters"));
    }
    Ok((token, false))
}

#[derive(Clone)]
struct ControlState {
    control: Control,
    store: LabStore,
}

/// The control routes, all behind `guard_control`. The caller adds the `Origin` guard.
pub fn control_router(control: Control, store: LabStore) -> Router {
    let guard = middleware::from_fn_with_state(control.clone(), guard_control);
    Router::new()
        .route("/api/v1/control", get(describe))
        .route("/api/v1/terminals", post(launch))
        .route("/api/v1/terminals/{id}", delete(remove))
        .route("/ws/terminals/{id}", get(open_socket))
        .method_not_allowed_fallback(refuse_method)
        .layer(DefaultBodyLimit::max(MAX_REQUEST_BYTES))
        // Like the method fallback, covers only the routes above it. Add new ones at the top.
        .route_layer(guard)
        .with_state(ControlState { control, store })
}

/// Whether errors for this path need a JSON body. Does not depend on `--control`, so the
/// answer does not tell whether control is on.
pub fn is_control_path(path: &str) -> bool {
    CONTROL_PATHS.iter().any(|route| {
        let rest = path.strip_prefix(route);
        rest.is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
    })
}

/// The answer of `guard_origin` for control paths.
pub fn refuse_untrusted() -> Response {
    let message = "This request came from an untrusted address or website.";
    ApiError::new(StatusCode::FORBIDDEN, message).into_response()
}

async fn refuse_method() -> ApiError {
    ApiError::new(StatusCode::METHOD_NOT_ALLOWED, "This method is not supported here.")
}

/// Lets a request through if it was made directly to this machine and has the control token.
async fn guard_control(
    State(control): State<Control>,
    request: Request,
    next: Next,
) -> Result<Response, ApiError> {
    if !is_direct_and_local(request.headers()) {
        warn!("refused a control request that is forwarded or not for a loopback host");
        let message = "Control only works on the machine that runs the hub.";
        return Err(ApiError::new(StatusCode::FORBIDDEN, message));
    }
    if !control.is_authorized(&request) {
        warn!("refused a control request without the control token");
        let message = "The control token is missing or wrong.";
        return Err(ApiError::new(StatusCode::UNAUTHORIZED, message));
    }
    Ok(next.run(request).await)
}

/// Stricter than `guard_origin`, which allows any `Host` when the hub has a token.
fn is_direct_and_local(headers: &HeaderMap) -> bool {
    let mut hosts = headers.get_all(header::HOST).iter();
    let local = match (hosts.next(), hosts.next()) {
        (Some(host), None) => host.to_str().is_ok_and(is_loopback),
        _ => false,
    };
    // Header names are always lowercase here.
    let forwarded = headers
        .keys()
        .any(|name| name == header::FORWARDED || name.as_str().starts_with("x-forwarded-"));
    local && !forwarded
}

fn is_websocket_upgrade(request: &Request) -> bool {
    let lists = |name, wanted: &str| {
        let values = request.headers().get_all(name).iter();
        values
            .filter_map(|value| value.to_str().ok())
            .flat_map(|value| value.split(','))
            .any(|item| item.trim().eq_ignore_ascii_case(wanted))
    };
    request.method() == Method::GET
        && lists(header::CONNECTION, "upgrade")
        && lists(header::UPGRADE, "websocket")
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ControlInfo {
    tmux: bool,
    agents: Vec<AgentKind>,
    recent_folders: Vec<String>,
    /// All of them, also those of ended agents. Oldest first.
    terminals: Vec<TerminalAccess>,
}

async fn describe(
    State(ControlState { control, store }): State<ControlState>,
) -> Result<Json<ControlInfo>, ApiError> {
    let folders = workspaces_by_age(&store).await;
    let options = control
        .terminals
        .launch_options(folders, MAX_RECENT_FOLDERS)
        .await
        .map_err(|error| ApiError::internal(format!("Cannot look for agents: {error}")))?;
    let listed = control.terminals.all().await.into_iter();
    let access = |known: Terminal| TerminalAccess::new(&control.terminals, known.meta.terminal_id);
    Ok(Json(ControlInfo {
        tmux: options.tmux,
        agents: options.agents,
        recent_folders: options.folders,
        terminals: listed.map(access).collect(),
    }))
}

/// Distinct workspaces of the known sessions, newest first. They may not exist here.
async fn workspaces_by_age(store: &LabStore) -> Vec<String> {
    let mut sessions = store.snapshot().await;
    sessions.sort_by_key(|session| std::cmp::Reverse(session.last_event_at));
    let mut seen = HashSet::new();
    sessions
        .into_iter()
        .map(|session| session.workspace_path)
        .filter(|folder| seen.insert(folder.clone()))
        .collect()
}

/// Names an agent kind, never a command.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct LaunchRequest {
    agent_kind: AgentKind,
    workspace_path: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TerminalAccess {
    terminal_id: Uuid,
    attach_command: String,
}

impl TerminalAccess {
    fn new(terminals: &Terminals, terminal_id: Uuid) -> Self {
        Self { terminal_id, attach_command: terminals.tmux().attach_hint(terminal_id) }
    }
}

async fn launch(
    State(ControlState { control, store }): State<ControlState>,
    body: Result<Json<LaunchRequest>, JsonRejection>,
) -> Result<(StatusCode, Json<TerminalAccess>), ApiError> {
    let Json(LaunchRequest { agent_kind, workspace_path }) = body?;
    detached(async move {
        let terminal_id = Uuid::new_v4();
        info!(action = "launch", %terminal_id, ?agent_kind, "control requested");
        let launched = start_agent(&control, &store, terminal_id, agent_kind, &workspace_path).await;
        launched.inspect_err(
            |error| warn!(action = "launch", %terminal_id, ?agent_kind, %error, "control failed"),
        )?;
        info!(action = "launch", %terminal_id, ?agent_kind, "control done");
        Ok((StatusCode::CREATED, Json(TerminalAccess::new(&control.terminals, terminal_id))))
    })
    .await
}

/// Starts an agent and gives it a desk. Until its terminal is known, its session cannot get
/// the terminal of an earlier launch.
async fn start_agent(
    control: &Control,
    store: &LabStore,
    id: Uuid,
    kind: AgentKind,
    folder: &str,
) -> Result<(), LaunchError> {
    let prepared = control.terminals.prepare_launch(id, kind, folder).await?;
    let pending = store.announce_launch(kind, prepared.workspace()).await;
    let started = control.terminals.start(prepared).await;
    if matches!(started, Err(LaunchError::TmuxFailed(_))) {
        // The agent may run anyway, for example after a timeout. The user need not wait for this.
        let (terminals, store) = (control.terminals.clone(), store.clone());
        tokio::spawn(async move {
            terminals.refresh().await;
            store.sync_desks(&terminals).await;
            drop(pending);
        });
    } else {
        store.sync_desks(&control.terminals).await;
        drop(pending);
    }
    started.map(|_| ())
}

async fn remove(
    State(ControlState { control, store }): State<ControlState>,
    id: Result<Path<Uuid>, PathRejection>,
) -> Result<StatusCode, ApiError> {
    let unknown = || ApiError::new(StatusCode::NOT_FOUND, "This terminal does not exist.");
    let Path(terminal_id) = id.map_err(|_| unknown())?;
    detached(async move {
        let Some(terminal) = control.terminals.get(terminal_id).await else {
            info!(action = "remove", %terminal_id, "already removed or unknown");
            return Err(unknown());
        };
        let agent_kind = terminal.meta.agent_kind;
        info!(action = "remove", %terminal_id, ?agent_kind, "control requested");
        let removed = control.terminals.remove(terminal_id).await.inspect_err(
            |error| warn!(action = "remove", %terminal_id, ?agent_kind, %error, "control failed"),
        )?;
        store.sync_desks(&control.terminals).await;
        // False if another request was faster.
        if !removed {
            info!(action = "remove", %terminal_id, ?agent_kind, "already removed");
            return Err(unknown());
        }
        info!(action = "remove", %terminal_id, ?agent_kind, "control done");
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}

/// Connects one browser terminal. An unknown ID is reported after the upgrade.
async fn open_socket(
    State(ControlState { control, .. }): State<ControlState>,
    id: Result<Path<Uuid>, PathRejection>,
    socket: Result<WebSocketUpgrade, WebSocketUpgradeRejection>,
) -> Result<Response, ApiError> {
    let refuse = |message: &str| ApiError::new(StatusCode::BAD_REQUEST, message);
    let socket = socket.map_err(|_| refuse("This address only accepts WebSockets."))?;
    let terminal_id = id.ok().map(|Path(id)| id);
    control_socket::upgrade(socket, control.terminals, control.viewers, terminal_id)
        .ok_or_else(|| refuse(&format!("The client must offer the subprotocol {PROTOCOL}.")))
}

/// Runs `work` in its own task. A handler is dropped when its client goes away, which would
/// otherwise stop the work halfway.
async fn detached<T: Send + 'static>(
    work: impl Future<Output = Result<T, ApiError>> + Send + 'static,
) -> Result<T, ApiError> {
    tokio::spawn(work)
        .await
        .unwrap_or_else(|_| Err(ApiError::internal("The hub could not finish this.".into())))
}

/// Answers with `{"error": message}`. The message is shown to the user.
#[derive(Debug)]
struct ApiError {
    status: StatusCode,
    message: String,
}

impl ApiError {
    fn new(status: StatusCode, message: &str) -> Self {
        Self { status, message: message.to_string() }
    }

    fn internal(message: String) -> Self {
        Self { status: StatusCode::INTERNAL_SERVER_ERROR, message }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.status, Json(json!({ "error": self.message }))).into_response()
    }
}

impl From<LaunchError> for ApiError {
    fn from(error: LaunchError) -> Self {
        let status = match error {
            LaunchError::UnknownAgent
            | LaunchError::FolderNotFound
            | LaunchError::FolderNotAccessible
            | LaunchError::NotADirectory => StatusCode::BAD_REQUEST,
            LaunchError::TooManyTerminals => StatusCode::CONFLICT,
            LaunchError::TmuxMissing | LaunchError::ChecksTimedOut => {
                StatusCode::SERVICE_UNAVAILABLE
            }
            LaunchError::TmuxFailed(_) => StatusCode::INTERNAL_SERVER_ERROR,
        };
        Self { status, message: error.to_string() }
    }
}

/// For errors of `Terminals::remove`, where only a missing tmux gives `NotFound`.
impl From<io::Error> for ApiError {
    fn from(error: io::Error) -> Self {
        match error.kind() {
            io::ErrorKind::NotFound => LaunchError::TmuxMissing.into(),
            _ => LaunchError::TmuxFailed(error.to_string()).into(),
        }
    }
}

impl From<JsonRejection> for ApiError {
    fn from(rejection: JsonRejection) -> Self {
        match rejection.status() {
            StatusCode::PAYLOAD_TOO_LARGE => {
                Self::new(StatusCode::PAYLOAD_TOO_LARGE, "The request is too large.")
            }
            StatusCode::UNSUPPORTED_MEDIA_TYPE => {
                Self::new(StatusCode::UNSUPPORTED_MEDIA_TYPE, "The request must be JSON.")
            }
            _ => Self::new(StatusCode::BAD_REQUEST, "The request is not valid."),
        }
    }
}

#[cfg(test)]
mod tests;
