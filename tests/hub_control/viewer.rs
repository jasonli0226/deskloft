//! A browser terminal that is open while the hub runs and stops.

use tokio_tungstenite::tungstenite::client::{client, IntoClientRequest};
use tokio_tungstenite::tungstenite::{Message, WebSocket};

use super::*;

const TERMINAL_ID: &str = "7f1c1b6e-3f0a-4c55-9d2e-0b8f5a1c2d3e";
const SECRET: &str = "secret-marker";
/// Ending a viewer takes no longer than this, plus the time to stop the hub.
const PROMPT: Duration = Duration::from_secs(3);

fn hex(text: &str) -> String {
    text.bytes().map(|byte| format!("{byte:02x}")).collect()
}

/// Makes the fake tmux list one running agent.
fn add_terminal(home: &Home) {
    let meta = format!(
        r#"{{"terminal_id":"{TERMINAL_ID}","agent_kind":"pi-agent","workspace":"/",
            "launched_at":"2026-01-01T00:00:00Z","agent_session_id":null}}"#
    );
    // The PID is this process, which certainly runs. Nothing here ends the agent.
    let pane = format!("dl-{TERMINAL_ID}|{}|0|{}\n", std::process::id(), hex(&meta));
    fs::write(home.0.join("pane"), pane).unwrap();
}

/// Attaches, types `SECRET` and waits for its echo.
fn view(hub: &Hub) -> WebSocket<TcpStream> {
    let stream = TcpStream::connect(("127.0.0.1", hub.port)).unwrap();
    stream.set_read_timeout(Some(WAIT_LIMIT)).unwrap();
    let url = format!("ws://127.0.0.1:{}/ws/terminals/{TERMINAL_ID}", hub.port);
    let mut request = url.into_client_request().unwrap();
    let protocols = format!("deskloft.terminal.v1, deskloft.control.{}", hex(TOKEN));
    request.headers_mut().insert("sec-websocket-protocol", protocols.parse().unwrap());
    let (mut socket, _) = client(request, stream).unwrap();
    socket.send(Message::text(r#"{"type":"resize","cols":80,"rows":24}"#)).unwrap();
    socket.send(Message::binary(format!("{SECRET}\r").into_bytes())).unwrap();
    let mut seen = String::new();
    while !seen.contains(SECRET) {
        seen += &String::from_utf8_lossy(&socket.read().unwrap().into_data());
    }
    socket
}

#[test]
fn ctrl_c_is_fast_with_a_viewer_and_logs_never_show_the_terminal() {
    let home = Home::new();
    add_terminal(&home);
    let hub = Hub::start_with(&home, Some(TOKEN), &[("RUST_LOG", "trace")]);
    let mut socket = view(&hub);
    let attached = fs::read_to_string(home.0.join("attached")).unwrap();

    // The browser reads the close frame and answers it.
    let browser = std::thread::spawn(move || loop {
        if let Message::Close(frame) = socket.read().unwrap() {
            return frame.unwrap().code;
        }
    });
    let start = Instant::now();
    let printed = hub.interrupt();

    assert!(start.elapsed() < PROMPT, "{:?}", start.elapsed());
    assert_eq!(u16::from(browser.join().unwrap()), 1001);
    let alive = Command::new("kill").args(["-0", attached.trim()]).output().unwrap();
    assert!(!alive.status.success(), "the attach client still runs");
    let logs = printed.stderr;
    assert!(logs.contains("TRACE"), "{logs}");
    assert!(logs.contains("attach") && logs.contains("detach"), "{logs}");
    for secret in [SECRET, &hex(SECRET), TOKEN, &hex(TOKEN)] {
        assert!(!logs.contains(secret), "{logs}");
    }
}

#[test]
fn ctrl_c_is_fast_with_a_viewer_that_does_not_answer() {
    let home = Home::new();
    add_terminal(&home);
    let hub = Hub::start(&home, Some(TOKEN));
    let _silent = view(&hub);

    let start = Instant::now();
    hub.interrupt();

    assert!(start.elapsed() < PROMPT, "{:?}", start.elapsed());
}
