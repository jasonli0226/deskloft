//! Who may use the control routes. Launches nothing.

use super::*;

const HUB_TOKEN: &str = "hub-token-0123456789";

/// Every control route, with a body that would be valid.
fn routes() -> [(Method, String, String); 4] {
    let launch = json!({ "agentKind": "custom", "workspacePath": "/" }).to_string();
    let id = Uuid::new_v4();
    [
        (Method::GET, "/api/v1/control".into(), String::new()),
        (Method::POST, "/api/v1/terminals".into(), launch),
        (Method::DELETE, format!("/api/v1/terminals/{id}"), String::new()),
        (Method::GET, format!("/ws/terminals/{id}"), String::new()),
    ]
}

#[tokio::test]
async fn control_routes_do_not_exist_by_default() {
    let app = app_with(None, None, LabStore::new(false));
    for (method, uri, body) in routes() {
        let (status, _) = send(&app, authorized(method, &uri, &body)).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{uri}");
    }
}

#[tokio::test]
async fn requires_the_control_token() {
    let control = Control::new(idle_terminals(), TOKEN.into());
    let app = app_with(Some(control), Some(HUB_TOKEN), LabStore::new(false));
    let longer = format!("Bearer {TOKEN}0");
    let hub = format!("Bearer {HUB_TOKEN}");
    let wrong = ["", "Bearer ", "Bearer wrong", TOKEN, &longer, &hub].map(Some);
    for auth in wrong.into_iter().chain([None]) {
        for (method, uri, body) in routes() {
            let mut headers = vec![("host", HOST), ("content-type", "application/json")];
            headers.extend(auth.map(|auth| ("authorization", auth)));
            let response = send(&app, request(method, &uri, &headers, &body)).await;
            assert_error(&response, StatusCode::UNAUTHORIZED, "");
        }
    }
    let (status, _) = send(&app, authorized(Method::GET, "/api/v1/control", "")).await;
    assert_eq!(status, StatusCode::OK);
    // And the control token does not open the telemetry routes.
    let (status, _) = send(&app, authorized(Method::GET, "/api/v1/state", "")).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn control_token_in_the_url_is_refused() {
    let app = app(idle_terminals());
    for name in ["token", "access_token", "control_token"] {
        let uri = format!("/api/v1/control?{name}={TOKEN}");
        let response = send(&app, request(Method::GET, &uri, &[("host", HOST)], "")).await;
        assert_error(&response, StatusCode::UNAUTHORIZED, "");
    }
}

#[tokio::test]
async fn control_takes_the_subprotocol_only_for_websocket_upgrades() {
    let app = app(idle_terminals());
    let hex = |text: &str| text.bytes().map(|byte| format!("{byte:02x}")).collect::<String>();
    let offer = |prefix: &str, token: &str| format!("deskloft.terminal.v1, {prefix}{}", hex(token));
    let right = offer("deskloft.control.", TOKEN);
    let wrong = offer("deskloft.control.", "wrong");
    let hub_prefix = offer("deskloft.token.", TOKEN);
    let right = ("sec-websocket-protocol", right.as_str());
    let wrong = ("sec-websocket-protocol", wrong.as_str());
    let hub_prefix = ("sec-websocket-protocol", hub_prefix.as_str());
    let upgrade = ("upgrade", "WebSocket");
    let connection = ("connection", "keep-alive, Upgrade");
    let (ok, refused) = (StatusCode::OK, StatusCode::UNAUTHORIZED);
    for (method, headers, expected) in [
        (Method::GET, vec![upgrade, connection, right], ok),
        (Method::GET, vec![right], refused),
        (Method::GET, vec![upgrade, right], refused),
        (Method::GET, vec![connection, right], refused),
        (Method::GET, vec![("upgrade", "h2c"), connection, right], refused),
        (Method::GET, vec![upgrade, connection, wrong], refused),
        (Method::GET, vec![upgrade, connection, hub_prefix], refused),
        (Method::GET, vec![upgrade, connection], refused),
        // Not an upgrade, whatever the headers say. 405 would mean that the guard let it in.
        (Method::POST, vec![upgrade, connection, right], refused),
    ] {
        let headers = [vec![("host", HOST)], headers].concat();
        let response = app
            .clone()
            .oneshot(request(method, "/api/v1/control", &headers, ""))
            .await
            .unwrap();
        assert_eq!(response.status(), expected, "{headers:?}");
        assert!(!response.headers().contains_key("sec-websocket-protocol"));
    }
}

#[tokio::test]
async fn control_is_loopback_only() {
    let bearer = format!("Bearer {TOKEN}");
    let token = ("authorization", bearer.as_str());
    let local = ("host", HOST);
    for hub_token in [None, Some(HUB_TOKEN)] {
        let control = Control::new(idle_terminals(), TOKEN.into());
        let app = app_with(Some(control), hub_token, LabStore::new(false));
        for headers in [
            vec![("host", "192.168.1.10:4517")],
            vec![("host", "localhost.evil.example")],
            vec![],
            vec![local, ("host", "evil.example")],
            vec![local, ("forwarded", "for=192.0.2.1")],
            vec![local, ("x-forwarded-for", "127.0.0.1")],
            vec![local, ("X-Forwarded-Host", "localhost")],
            vec![local, ("x-forwarded-proto", "http")],
            vec![local, ("x-forwarded-anything", "")],
        ] {
            for (method, uri, body) in routes() {
                let headers = [headers.clone(), vec![token]].concat();
                let (status, _) = send(&app, request(method, &uri, &headers, &body)).await;
                assert_eq!(status, StatusCode::FORBIDDEN, "{uri} {headers:?}");
            }
        }
    }
}

#[tokio::test]
async fn control_checks_the_host_before_the_token() {
    let control = Control::new(idle_terminals(), TOKEN.into());
    let app = app_with(Some(control), Some(HUB_TOKEN), LabStore::new(false));
    let headers = [("host", "192.168.1.10:4517")];
    let response = send(&app, request(Method::GET, "/api/v1/control", &headers, "")).await;
    assert_error(&response, StatusCode::FORBIDDEN, "");
}

#[tokio::test]
async fn control_refuses_foreign_origins() {
    let app = app(idle_terminals());
    for origin in ["https://evil.example", "http://localhost:9999", "null"] {
        for (method, uri, body) in routes() {
            let mut request = authorized(method, &uri, &body);
            request.headers_mut().insert("origin", origin.parse().unwrap());
            let (status, _) = send(&app, request).await;
            assert_eq!(status, StatusCode::FORBIDDEN, "{origin} {uri}");
        }
    }
    let mut request = authorized(Method::GET, "/api/v1/control", "");
    let origin = format!("http://{HOST}");
    request.headers_mut().insert("origin", origin.parse().unwrap());
    assert_eq!(send(&app, request).await.0, StatusCode::OK);
}

#[tokio::test]
async fn control_refusals_have_a_json_body() {
    // Without a hub token, the outer guard refuses these before the control guard sees them.
    let app = app(idle_terminals());
    for (method, uri, body) in routes() {
        for (name, value) in [("origin", "https://evil.example"), ("host", "evil.example")] {
            let mut request = authorized(method.clone(), &uri, &body);
            request.headers_mut().insert(name, value.parse().unwrap());
            assert_error(&send(&app, request).await, StatusCode::FORBIDDEN, "");
        }
    }
}

#[tokio::test]
async fn control_wrong_methods_have_a_json_body() {
    let app = app(idle_terminals());
    for (uri, allowed) in [
        ("/api/v1/control", "GET,HEAD"),
        ("/api/v1/terminals", "POST"),
        ("/api/v1/terminals/x", "DELETE"),
        ("/ws/terminals/x", "GET,HEAD"),
    ] {
        let request = authorized(Method::PUT, uri, "");
        assert_error(&send(&app, request).await, StatusCode::METHOD_NOT_ALLOWED, "");
        let response = app.clone().oneshot(authorized(Method::PUT, uri, "")).await.unwrap();
        assert_eq!(response.headers()["allow"], allowed);

        // The token is still checked first.
        let request = request_without_token(Method::PUT, uri);
        assert_error(&send(&app, request).await, StatusCode::UNAUTHORIZED, "");
    }
}

#[tokio::test]
async fn telemetry_refusals_stay_empty() {
    let app = app(idle_terminals());
    let size = async |request: Request<Body>| {
        let response = app.clone().oneshot(request).await.unwrap();
        let status = response.status();
        let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        (status, body.len())
    };
    for uri in ["/api/v1/state", "/ws", "/api/v1/controls"] {
        let foreign = request(Method::GET, uri, &[("host", "evil.example")], "");
        assert_eq!(size(foreign).await, (StatusCode::FORBIDDEN, 0), "{uri}");
    }
    let wrong_method = authorized(Method::PUT, "/api/v1/state", "");
    assert_eq!(size(wrong_method).await, (StatusCode::METHOD_NOT_ALLOWED, 0));
}

#[tokio::test]
async fn control_paths_look_nonexistent_by_default() {
    let app = app_with(None, None, LabStore::new(false));
    for uri in ["/api/v1/control", "/api/v1/terminals", "/api/v1/terminals/x", "/ws/terminals/x", "/nonexistent"] {
        for method in [Method::GET, Method::PUT, Method::DELETE] {
            let response = send(&app, authorized(method, uri, "")).await;
            assert_eq!(response, (StatusCode::NOT_FOUND, Value::Null), "{uri}");
        }
    }
}

fn request_without_token(method: Method, uri: &str) -> Request<Body> {
    request(method, uri, &[("host", HOST)], "")
}
