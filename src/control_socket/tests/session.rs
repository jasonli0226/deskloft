//! What a viewer sees and types.

use std::process::Command;

use super::*;

/// Set for the child process of `never_logs_terminal_bytes`.
const CHILD: &str = "DESKLOFT_TEST_LOG_CHILD";
const SECRET: &str = "secret-marker";

#[tokio::test]
async fn types_and_reads() {
    let Some(hub) = Hub::start(Limits::default()).await else {
        return;
    };
    let id = hub.launch(AgentKind::PiAgent).await;
    let mut client = hub.view(id).await;

    client.keys("hello\r").await;

    client.read_until("hello").await;
    hub.finish().await;
}

/// Without help, tmux rounds to the 256 colors that `TERM` promises.
#[tokio::test]
async fn shows_exact_colors() {
    let Some(hub) = Hub::start(Limits::default()).await else {
        return;
    };
    let script = r"printf '\033[38;2;1;22;203mtext \033[48;2;4;55;106mback'; exec cat";
    let id = hub.launch_script(script).await;
    let mut client = hub.view(id).await;

    client.read_until("38;2;1;22;203").await;
    client.read_until("48;2;4;55;106").await;
    hub.finish().await;
}

/// The agent writes down the raw bytes it gets. They are sent at once, before tmux is ready.
#[tokio::test]
async fn input_arrives_unchanged_and_in_order() {
    let Some(hub) = Hub::start(Limits::default()).await else {
        return;
    };
    let id = hub.launch_script("stty raw -echo; printf started; exec cat > \"$0\"").await;
    let out = hub.tmux.dir.join(format!("out-{id}"));
    let mut warm_up = hub.view(id).await;
    warm_up.read_until("started").await;

    let mut client = hub.connect(id).await;
    let mut expected = String::from("\u{3}\r\u{4}");
    // Both in one packet, so that the keys are there while tmux still starts.
    client.0.feed(Frame::text(RESIZE)).await.unwrap();
    client.keys(&expected).await;
    for number in 0..500 {
        let keys = format!("{number} ");
        client.keys(&keys).await;
        expected.push_str(&keys);
    }

    let read = || std::fs::read_to_string(&out).unwrap_or_default();
    wait_until("the input", || read().len() >= expected.len()).await;
    assert_eq!(read(), expected);
    hub.finish().await;
}

#[tokio::test]
async fn resizes_the_agent() {
    let Some(hub) = Hub::start(Limits::default()).await else {
        return;
    };
    let id = hub.launch_script(PRINT_SIZE).await;
    let mut client = hub.view(id).await;
    client.read_until("started").await;
    client.keys("\r").await;
    client.read_until("24 80").await;

    for (cols, rows, expected) in [(100, 40, "40 100"), (0, 0, "1 2"), (70_000, 70_000, "300 500")]
    {
        client.text(&format!(r#"{{"type":"resize","cols":{cols},"rows":{rows}}}"#)).await;
        let format = ["display-message", "-p", "-t", &format!("=dl-{id}:"), "#{pane_height} #{pane_width}"];
        wait_until(expected, || hub.tmux.query(&format).trim() == expected).await;
    }
    client.text(r#"{"type":"resize","cols":100,"rows":40}"#).await;
    client.keys("\r").await;
    client.read_until("40 100").await;
    hub.finish().await;
}

#[tokio::test]
async fn closing_a_viewer_keeps_the_agent() {
    let Some(hub) = Hub::start(Limits::default()).await else {
        return;
    };
    let id = hub.launch(AgentKind::PiAgent).await;
    let agent = hub.terminals.get(id).await.unwrap().pid.unwrap();
    let mut client = hub.view(id).await;
    client.keys("remember me\r").await;
    client.read_until("remember me").await;
    let viewers = hub.attach_clients();
    assert_eq!(viewers.len(), 1);

    client.0.close(None).await.unwrap();

    hub.viewers.all_gone().await;
    // Also not as zombies.
    assert_eq!(live_pids(&viewers), Some(HashSet::new()));
    assert_eq!(is_running(agent), Some(true));
    let mut client = hub.view(id).await;
    client.read_until("remember me").await;

    // A client that vanishes without a close frame.
    let viewers = hub.attach_clients();
    drop(client);
    hub.viewers.all_gone().await;
    assert_eq!(live_pids(&viewers), Some(HashSet::new()));
    assert_eq!(is_running(agent), Some(true));
    hub.finish().await;
}

#[tokio::test]
async fn shows_the_last_screen_of_an_exited_agent() {
    let Some(hub) = Hub::start(Limits::default()).await else {
        return;
    };
    // tmux scrolls by one line to say that the agent has ended.
    let id = hub.launch_script("echo first line; echo it went wrong; exit 3").await;
    wait_until("the agent's end", || hub.tmux.panes()[0].dead).await;
    hub.terminals.refresh().await;
    assert_eq!(hub.terminals.get(id).await.unwrap().status, TerminalStatus::Exited);

    let mut client = hub.view(id).await;

    client.read_until("it went wrong").await;
    hub.finish().await;
}

#[tokio::test]
async fn refuses_a_socket_without_the_control_token() {
    let Some(hub) = Hub::start(Limits::default()).await else {
        return;
    };
    let id = hub.launch(AgentKind::PiAgent).await;
    let hub_token = token_protocol(HUB_TOKEN);
    let hub_prefix = token_protocol(HUB_TOKEN).replace("control", "token");
    let bearer = format!("Bearer {HUB_TOKEN}");
    for (name, value) in [
        ("x-nothing", ""),
        ("sec-websocket-protocol", PROTOCOL),
        ("sec-websocket-protocol", &format!("{PROTOCOL}, {hub_token}")),
        ("sec-websocket-protocol", &format!("{PROTOCOL}, {hub_prefix}")),
        ("authorization", &bearer),
    ] {
        let socket = TcpSocket::new_v4().unwrap();
        let status = status_of(hub.handshake(id, &[(name, value)], socket).await);
        assert_eq!(status, StatusCode::UNAUTHORIZED, "{name}: {value}");
    }
    assert!(hub.attach_clients().is_empty());
    hub.finish().await;
}

#[tokio::test]
async fn refuses_a_client_without_the_terminal_protocol() {
    let Some(hub) = Hub::start(Limits::default()).await else {
        return;
    };
    let id = hub.launch(AgentKind::PiAgent).await;
    let bearer = format!("Bearer {TOKEN}");
    for protocols in [token_protocol(TOKEN), format!("deskloft.v1, {}", token_protocol(TOKEN))] {
        let headers = [("sec-websocket-protocol", protocols.as_str())];
        let status = status_of(hub.handshake(id, &headers, TcpSocket::new_v4().unwrap()).await);
        assert_eq!(status, StatusCode::BAD_REQUEST);
    }
    let headers = [("authorization", bearer.as_str())];
    let status = status_of(hub.handshake(id, &headers, TcpSocket::new_v4().unwrap()).await);
    assert_eq!(status, StatusCode::BAD_REQUEST);
    hub.finish().await;
}

/// Runs itself again with every log turned on, because logging is set up once per process.
#[test]
fn never_logs_terminal_bytes() {
    if std::env::var_os(CHILD).is_some() {
        crate::logging::init();
        return tokio::runtime::Runtime::new().unwrap().block_on(type_a_secret());
    }
    for filter in ["trace", "trace,tungstenite::protocol=trace,tokio_tungstenite=trace"] {
        let output = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "control_socket::tests::session::never_logs_terminal_bytes"])
            .env(CHILD, "1")
            .env("RUST_LOG", filter)
            .env("NO_COLOR", "1")
            .output()
            .unwrap();
        let logs = String::from_utf8_lossy(&output.stderr);
        assert!(output.status.success(), "{}{logs}", String::from_utf8_lossy(&output.stdout));
        assert!(logs.contains("TRACE"), "{logs}");
        for action in ["attach", "detach"] {
            let start = format!("control action=\"{action}\" terminal_id=");
            let line = logs.lines().find(|line| line.contains(&start)).unwrap();
            assert!(line.ends_with(" agent_kind=PiAgent"), "{line}");
        }
        let hex: String = SECRET.bytes().map(|byte| format!("{byte:02x}")).collect();
        let list = format!("{:?}", SECRET.as_bytes());
        for secret in [SECRET, &hex, list.trim_matches(['[', ']']), TOKEN, &token_protocol(TOKEN)] {
            assert!(!logs.contains(secret), "{secret} is in {logs}");
        }
    }
}

async fn type_a_secret() {
    let Some(hub) = Hub::start(Limits::default()).await else {
        return;
    };
    let id = hub.launch(AgentKind::PiAgent).await;
    let mut client = hub.view(id).await;
    client.keys(&format!("{SECRET}\r")).await;
    client.read_until(SECRET).await;
    client.text(SECRET).await;
    assert_eq!(client.close_code().await, 4000);
    hub.viewers.all_gone().await;
    hub.finish().await;
}
