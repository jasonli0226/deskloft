//! Browser-facing request guard: blocks cross-origin access and DNS rebinding.

use axum::extract::{Request, State};
use axum::http::uri::Authority;
use axum::http::{header, HeaderMap, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};

use crate::control;

/// The hub itself only speaks plain HTTP.
const LISTENER_SCHEME: &str = "http";
/// Set by TLS-terminating proxies such as `tailscale serve`. Web pages cannot add it to a
/// WebSocket handshake, and adding it to a fetch needs a CORS preflight the hub never grants.
const FORWARDED_PROTO: &str = "x-forwarded-proto";
const LOOPBACK_HOSTS: [&str; 3] = ["localhost", "127.0.0.1", "[::1]"];

/// Rejects requests whose `Origin` differs from the served scheme and `Host`. Without a token, `Host` must
/// also be loopback, so a hostname rebound to 127.0.0.1 cannot reach the hub.
pub async fn guard_origin(
    State(token_required): State<bool>,
    request: Request,
    next: Next,
) -> Response {
    if is_trusted(request.headers(), token_required) {
        return next.run(request).await;
    }
    let path = request.uri().path();
    tracing::warn!(path, "rejected untrusted Host or Origin");
    if control::is_control_path(path) {
        control::refuse_untrusted()
    } else {
        StatusCode::FORBIDDEN.into_response()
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
            .is_some_and(|((scheme, authority), host)| {
                scheme.eq_ignore_ascii_case(served_scheme(headers))
                    && authority.eq_ignore_ascii_case(host)
            }),
    }
}

/// The scheme the browser used to reach the hub. Chained proxies send a list, client side first.
fn served_scheme(headers: &HeaderMap) -> &str {
    headers
        .get(FORWARDED_PROTO)
        .and_then(|v| v.to_str().ok())
        .and_then(|protos| protos.split(',').next())
        .map_or(LISTENER_SCHEME, str::trim)
}

/// Whether the request came straight from this machine, as far as its headers tell. Stricter than
/// `guard_origin`, which allows any `Host` when the hub has a token. A proxy or tunnel that
/// keeps a loopback `Host` and adds no forwarding header cannot be recognized.
pub(crate) fn is_direct_and_local(headers: &HeaderMap) -> bool {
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

pub(crate) fn is_loopback(host: &str) -> bool {
    !host.contains('@')
        && host.parse::<Authority>().is_ok_and(|authority| {
            LOOPBACK_HOSTS
                .iter()
                .any(|allowed| authority.host().eq_ignore_ascii_case(allowed))
        })
}

#[cfg(test)]
mod tests {
    use super::is_loopback;

    #[test]
    fn rejects_userinfo_and_non_loopback_hosts() {
        for host in ["localhost", "LOCALHOST:4517", "127.0.0.1", "127.0.0.1:4517", "[::1]:4517"] {
            assert!(is_loopback(host), "{host}");
        }
        for host in [
            "evil@127.0.0.1",
            "evil@localhost:4517",
            "user:pass@[::1]:4517",
            "evil.example",
            "",
        ] {
            assert!(!is_loopback(host), "{host}");
        }
    }
}
