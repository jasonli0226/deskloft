//! Checks the token that a request carries. Shared by the telemetry and the control routes,
//! which use different tokens.

use axum::http::{header, HeaderMap};
use subtle::ConstantTimeEq;

/// Takes the same time wherever the first difference is. Only the length can leak. An empty
/// secret matches nothing.
fn token_matches(token: &str, secret: &str) -> bool {
    !secret.is_empty() && token.as_bytes().ct_eq(secret.as_bytes()).into()
}

/// Whether the request has `Authorization: Bearer <secret>`.
pub fn has_bearer(headers: &HeaderMap, secret: &str) -> bool {
    headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .is_some_and(|token| token_matches(token, secret))
}

/// Whether the request offers the WebSocket subprotocol `<prefix><secret in hex>`. Browsers
/// cannot set `Authorization` on a WebSocket. Never select this subprotocol, because the
/// response would then repeat the token.
pub fn offers_token(headers: &HeaderMap, prefix: &str, secret: &str) -> bool {
    let secret: String = secret.bytes().map(|byte| format!("{byte:02x}")).collect();
    headers
        .get_all(header::SEC_WEBSOCKET_PROTOCOL)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .filter_map(|protocol| protocol.trim().strip_prefix(prefix))
        .any(|token| token_matches(token, &secret))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_empty_secret_never_matches() {
        let mut headers = HeaderMap::new();
        headers.insert(header::AUTHORIZATION, "Bearer ".parse().unwrap());
        headers.insert(header::SEC_WEBSOCKET_PROTOCOL, "a, deskloft.token.".parse().unwrap());

        assert!(!has_bearer(&headers, ""));
        assert!(!offers_token(&headers, "deskloft.token.", ""));
    }
}
