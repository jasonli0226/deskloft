//! Keeps the loft out of the frames of other pages. A page on another port of this machine
//! could otherwise show it, with its tokens, and trick the user into typing to an agent.

use axum::http::{header, HeaderValue};
use axum::response::Response;

const POLICY: HeaderValue = HeaderValue::from_static("frame-ancestors 'none'");
/// The same for browsers that do not know `frame-ancestors`.
const LEGACY_POLICY: HeaderValue = HeaderValue::from_static("DENY");

/// Belongs on every response, so it has to be the outermost layer.
pub async fn forbid_framing(mut response: Response) -> Response {
    let headers = response.headers_mut();
    headers.insert(header::CONTENT_SECURITY_POLICY, POLICY);
    headers.insert(header::X_FRAME_OPTIONS, LEGACY_POLICY);
    response
}

#[cfg(test)]
mod tests {
    use std::fs;

    use axum::body::Body;
    use axum::http::{Method, Request, StatusCode};
    use tower::ServiceExt;
    use uuid::Uuid;

    use crate::control::Control;
    use crate::server::{build_router, AppState};
    use crate::state::LabStore;
    use crate::terminal::tmux::Tmux;
    use crate::terminal::Terminals;

    /// Launches nothing. No tmux server has this name.
    fn idle_control() -> Control {
        let tmux = Tmux::new(format!("deskloft-test-{}", Uuid::new_v4()));
        Control::new(Terminals::new(tmux), "control-token-0123456789".into())
    }

    #[tokio::test]
    async fn no_response_can_be_framed() {
        let dir = std::env::temp_dir().join(format!("deskloft-framing-{}", Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        fs::write(dir.join("index.html"), "<p>loft</p>").unwrap();
        let folder = dir.to_str().unwrap().to_string();
        let local = "127.0.0.1:4517";

        for (control, static_dir) in [
            (None, None),
            (None, Some(folder.clone())),
            (Some(idle_control()), None),
            (Some(idle_control()), Some(folder)),
        ] {
            let page = if static_dir.is_some() { StatusCode::OK } else { StatusCode::NOT_FOUND };
            let locked =
                if control.is_some() { StatusCode::UNAUTHORIZED } else { StatusCode::NOT_FOUND };
            let case = format!("control {}, files {}", control.is_some(), static_dir.is_some());
            let state = AppState { store: LabStore::new(false), auth_token: None, control };
            let app = build_router(state, static_dir);
            for (method, uri, host, expected) in [
                (Method::GET, "/", local, page),
                (Method::GET, "/index.html", local, page),
                (Method::GET, "/missing", local, StatusCode::NOT_FOUND),
                (Method::GET, "/api/v1/health", local, StatusCode::OK),
                (Method::POST, "/api/v1/health", local, StatusCode::METHOD_NOT_ALLOWED),
                (Method::GET, "/ws", local, StatusCode::BAD_REQUEST),
                (Method::GET, "/api/v1/control", local, locked),
                (Method::GET, "/", "evil.example", StatusCode::FORBIDDEN),
            ] {
                let request = Request::builder().method(method).uri(uri).header("host", host);
                let request = request.body(Body::empty()).unwrap();
                let response = app.clone().oneshot(request).await.unwrap();
                assert_eq!(response.status(), expected, "{uri} {host}, {case}");
                let headers = response.headers();
                let policy = headers.get("content-security-policy");
                assert_eq!(policy.unwrap(), "frame-ancestors 'none'", "{uri} {host}, {case}");
                assert_eq!(headers.get("x-frame-options").unwrap(), "DENY", "{uri}, {case}");
            }
        }
        fs::remove_dir_all(&dir).unwrap();
    }
}
