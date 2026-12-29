//! How sockets end, and with which code.

use std::process::Command;

use super::*;

const SHORT: Duration = Duration::from_millis(300);

fn limits(first_resize: Duration, blocked: Duration) -> Limits {
    Limits { first_resize, blocked, ..Limits::default() }
}

#[tokio::test]
async fn closes_with_4004_for_unknown_terminals() {
    let Some(hub) = Hub::start(Limits::default()).await else {
        return;
    };
    let lost = terminal(TerminalStatus::Lost, None);
    insert(&hub.terminals, &lost).await;
    let lost = lost.meta.terminal_id.to_string();
    let unknown = Uuid::new_v4().to_string();
    for id in [lost.as_str(), &unknown, "not-an-id", "%ff"] {
        assert_eq!(hub.connect(id).await.close_code().await, 4004, "{id}");
    }
    hub.finish().await;
}

#[tokio::test]
async fn closes_with_4000_without_a_first_resize() {
    let Some(hub) = Hub::start(limits(SHORT, WAIT_LIMIT)).await else {
        return;
    };
    let id = hub.launch(AgentKind::PiAgent).await;
    assert_eq!(hub.connect(id).await.close_code().await, 4000);

    let mut typing = hub.connect(id).await;
    typing.keys("x").await;
    assert_eq!(typing.close_code().await, 4000);

    hub.viewers.all_gone().await;
    assert!(hub.attach_clients().is_empty());
    hub.finish().await;
}

#[tokio::test]
async fn closes_with_4000_for_invalid_messages() {
    let Some(hub) = Hub::start(Limits::default()).await else {
        return;
    };
    let id = hub.launch(AgentKind::PiAgent).await;
    for text in [
        "",
        "hello",
        "[]",
        r#"{"type":"resize"}"#,
        r#"{"type":"input","cols":80,"rows":24}"#,
        r#"{"type":"resize","cols":-1,"rows":24}"#,
        r#"{"type":"resize","cols":80.5,"rows":24}"#,
        r#"{"type":"resize","cols":null,"rows":24}"#,
        r#"{"type":"resize","cols":80,"rows":24,"argv":["sh"]}"#,
    ] {
        let mut first = hub.connect(id).await;
        first.text(text).await;
        assert_eq!(first.close_code().await, 4000, "{text}");

        let mut later = hub.view(id).await;
        later.text(text).await;
        assert_eq!(later.close_code().await, 4000, "{text}");
    }
    hub.finish().await;
}

#[tokio::test]
async fn takes_64_kib_of_input_but_not_more() {
    const LIMIT: usize = 64 * 1024;
    let Some(hub) = Hub::start(Limits::default()).await else {
        return;
    };
    let id = hub.launch_script("stty raw -echo; printf started; exec cat > \"$0\"").await;
    let out = hub.tmux.dir.join(format!("out-{id}"));
    let mut client = hub.view(id).await;
    client.read_until("started").await;
    client.keys(&"x".repeat(LIMIT)).await;
    let size = || std::fs::metadata(&out).map_or(0, |file| file.len());
    wait_until("the input", || size() == LIMIT as u64).await;

    client.keys(&"x".repeat(LIMIT + 1)).await;
    assert_eq!(client.close_code().await, 4000);
    assert_eq!(size(), LIMIT as u64);
    hub.finish().await;
}

#[tokio::test]
async fn closes_with_4009_for_too_many_viewers() {
    let Some(hub) = Hub::start(Limits::default()).await else {
        return;
    };
    let id = hub.launch(AgentKind::PiAgent).await;
    let mut clients = Vec::new();
    for _ in 0..MAX_VIEWERS {
        clients.push(hub.view(id).await);
    }
    wait_until("all viewers", || hub.attach_clients().len() == MAX_VIEWERS).await;
    assert_eq!(hub.view(id).await.close_code().await, 4009);

    // Another terminal has its own places.
    let other = hub.launch(AgentKind::Jas).await;
    let mut client = hub.view(other).await;
    client.keys("hello\r").await;
    client.read_until("hello").await;

    clients.pop();
    wait_until("a free place", || hub.viewers.join(id).is_some()).await;
    let mut client = hub.view(id).await;
    client.keys("hello\r").await;
    client.read_until("hello").await;
    hub.finish().await;
}

#[tokio::test]
async fn closes_with_4008_when_the_viewer_does_not_read() {
    let Some(hub) = Hub::start(limits(WAIT_LIMIT, Duration::from_secs(2))).await else {
        return;
    };
    let id = hub.launch_script("exec yes some-output").await;
    let agent = hub.terminals.get(id).await.unwrap().pid.unwrap();
    // Small, so that it is full soon.
    let socket = TcpSocket::new_v4().unwrap();
    socket.set_recv_buffer_size(4096).unwrap();
    let protocols = format!("{PROTOCOL}, {}", token_protocol(TOKEN));
    let headers = [("sec-websocket-protocol", protocols.as_str())];
    let mut slow = Client(hub.handshake(id, &headers, socket).await.unwrap());
    slow.text(RESIZE).await;
    let mut quick = hub.view(id).await;

    // The quick viewer reads all the time.
    let slow_ends = async {
        loop {
            quick.read_until("some-output").await;
            if hub.attach_clients().len() == 1 {
                break;
            }
        }
    };
    timeout(Duration::from_secs(60), slow_ends).await.expect("the slow viewer stays");

    assert_eq!(slow.close_code().await, 4008);
    quick.read_until("some-output").await;
    assert_eq!(is_running(agent), Some(true));
    hub.finish().await;
}

/// Resumes the process on drop, because a stopped tmux server cannot be cleaned up.
struct Stopped(String);

impl Stopped {
    fn new(pid: &str) -> Self {
        assert!(Command::new("kill").args(["-STOP", pid]).status().unwrap().success());
        Self(pid.to_string())
    }
}

impl Drop for Stopped {
    fn drop(&mut self) {
        let _ = Command::new("kill").args(["-CONT", &self.0]).status();
    }
}

#[tokio::test]
async fn closes_with_4008_when_the_terminal_takes_no_input() {
    let Some(hub) = Hub::start(limits(WAIT_LIMIT, SHORT)).await else {
        return;
    };
    let id = hub.launch(AgentKind::PiAgent).await;
    let mut client = hub.view(id).await;
    client.keys("ready\r").await;
    client.read_until("ready").await;
    let viewers = hub.attach_clients();
    let server = Stopped::new(hub.tmux.query(&["display-message", "-p", "#{pid}"]).trim());

    for _ in 0..4 {
        client.keys(&"x".repeat(64 * 1024)).await;
    }

    assert_eq!(client.close_code().await, 4008);
    assert_eq!(live_pids(&viewers), Some(HashSet::new()));
    drop(server);
    hub.finish().await;
}

#[tokio::test]
async fn closes_with_4004_when_the_agent_is_removed() {
    let Some(hub) = Hub::start(Limits::default()).await else {
        return;
    };
    let id = hub.launch(AgentKind::PiAgent).await;
    let mut client = hub.view(id).await;
    client.keys("ready\r").await;
    client.read_until("ready").await;

    let (removed, code) = tokio::join!(hub.terminals.remove(id), client.close_code());

    assert!(removed.unwrap());
    assert_eq!(code, 4004);
    hub.finish().await;
}

#[tokio::test]
async fn closes_with_4004_when_the_tmux_server_dies() {
    let Some(hub) = Hub::start(Limits::default()).await else {
        return;
    };
    let id = hub.launch(AgentKind::PiAgent).await;
    let mut client = hub.view(id).await;
    client.keys("ready\r").await;
    client.read_until("ready").await;

    hub.tmux.query(&["kill-server"]);

    assert_eq!(client.close_code().await, 4004);
    hub.finish().await;
}

#[tokio::test]
async fn closes_normally_when_the_viewer_is_detached() {
    let Some(hub) = Hub::start(Limits::default()).await else {
        return;
    };
    let id = hub.launch(AgentKind::PiAgent).await;
    let mut client = hub.view(id).await;
    client.keys("ready\r").await;
    client.read_until("ready").await;

    hub.tmux.query(&["detach-client", "-s", &format!("=dl-{id}")]);

    assert_eq!(client.close_code().await, 1000);
    assert_eq!(hub.terminals.get(id).await.unwrap().status, TerminalStatus::Running);
    hub.finish().await;
}

#[tokio::test]
async fn stopping_the_hub_closes_every_socket() {
    let Some(hub) = Hub::start(Limits::default()).await else {
        return;
    };
    let id = hub.launch(AgentKind::PiAgent).await;
    let agent = hub.terminals.get(id).await.unwrap().pid.unwrap();
    // One that has not sent its size, and one that is attached.
    let waiting = hub.connect(id).await;
    let mut attached = hub.view(id).await;
    attached.keys("ready\r").await;
    attached.read_until("ready").await;
    let viewers = hub.attach_clients();

    hub.viewers.stop();

    let codes = tokio::join!(waiting.close_code(), attached.close_code());
    assert_eq!(codes, (1001, 1001));
    timeout(WAIT_LIMIT, hub.viewers.all_gone()).await.unwrap();
    assert_eq!(live_pids(&viewers), Some(HashSet::new()));
    assert_eq!(is_running(agent), Some(true));
    // Too late.
    assert_eq!(hub.view(id).await.close_code().await, 1001);
    hub.finish().await;
}
