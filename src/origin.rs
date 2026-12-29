//! Browser-facing request guard: blocks cross-origin access and DNS rebinding.

use axum::extract::{Request, State};
use axum::http::uri::Authority;
use axum::http::{header, HeaderMap, StatusCode};
use axum::middleware::Next;
use axum::response::Response;

const LOOPBACK_HOSTS: [&str; 3] = ["localhost", "127.0.0.1", "[::1]"];

/// Rejects requests whose `Origin` differs from `Host`. Without a token, `Host` must
/// also be loopback, so a hostname rebound to 127.0.0.1 cannot reach the hub.
pub async fn guard_origin(
    State(token_required): State<bool>,
    request: Request,
    next: Next,
) -> Result<Response, StatusCode> {
    if is_trusted(request.headers(), token_required) {
        Ok(next.run(request).await)
    } else {
        tracing::warn!(path = request.uri().path(), "rejected untrusted Host or Origin");
        Err(StatusCode::FORBIDDEN)
    }
}

fn is_trusted(headers: &HeaderMap, token_required: bool) -> bool {
    let host = headers.get(header::HOST).and_then(|v| v.to_str().ok());

    if !token_required && !host.is_some_and(is_loopback) {
        return false;
    }

    match headers.get(header::ORIGIN) {
        // Non-browser clients and same-origin GETs do not send Origin.
        None => true,
        Some(origin) => origin
            .to_str()
            .ok()
            .and_then(|origin| origin.split_once("://"))
            .zip(host)
            .is_some_and(|((_, authority), host)| authority.eq_ignore_ascii_case(host)),
    }
}

fn is_loopback(host: &str) -> bool {
    host.parse::<Authority>().is_ok_and(|authority| {
        LOOPBACK_HOSTS
            .iter()
            .any(|allowed| authority.host().eq_ignore_ascii_case(allowed))
    })
}
