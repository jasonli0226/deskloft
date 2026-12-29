//! Real sockets, a private tmux server and fake agents; see `terminal::tests::setup`.

use std::collections::HashSet;
use std::net::SocketAddr;

use axum::http::StatusCode;
use tokio::net::{TcpListener, TcpSocket, TcpStream};
use tokio::task::JoinHandle;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::{Error, Message as Frame};
use tokio_tungstenite::WebSocketStream;

use super::viewers::{Limits, MAX_VIEWERS};
use super::*;
use crate::control::Control;
use crate::model::AgentKind;
use crate::process::{is_running, live_pids};
use crate::server::{build_router, AppState};
use crate::state::LabStore;
use crate::terminal::tests::{insert, setup, terminal};
use crate::terminal::tmux::test_server::TestServer;

mod closing;
mod session;

const TOKEN: &str = "control-token-0123456789";
const HUB_TOKEN: &str = "hub-token-0123456789";
const WAIT_LIMIT: Duration = Duration::from_secs(10);
const RESIZE: &str = r#"{"type":"resize","cols":80,"rows":24}"#;
/// Answers each line with the size of its terminal.
const PRINT_SIZE: &str = "stty -echo; echo started; while read -r _; do stty size; done";

/// A hub on a real port. Everything is cleaned up on drop.
struct Hub {
    address: SocketAddr,
    server: JoinHandle<()>,
    terminals: Terminals,
    viewers: Viewers,
    tmux: TestServer,
}

impl Drop for Hub {
    fn drop(&mut self) {
        self.server.abort();
    }
}

impl Hub {
    async fn start(limits: Limits) -> Option<Self> {
        let (tmux, terminals) = setup()?;
        let mut control = Control::new(terminals.clone(), TOKEN.into());
        control.viewers = Viewers::new(limits);
        let viewers = control.viewers.clone();
        let state = AppState {
            store: LabStore::with_lan(false, false),
            auth_token: Some(HUB_TOKEN.into()),
            control: Some(control),
        };
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            axum::serve(listener, build_router(state, None)).await.unwrap();
        });
        Some(Self { address, server, terminals, viewers, tmux })
    }

    /// Call this at the end of a test. An attach client that starts too late would start another
    /// tmux server.
    async fn finish(self) {
        self.viewers.stop();
        timeout(WAIT_LIMIT, self.viewers.all_gone()).await.expect("a viewer stays");
    }

    async fn launch(&self, kind: AgentKind) -> Uuid {
        self.terminals.launch(kind, "~").await.unwrap().meta.terminal_id
    }

    /// Runs a shell script as the agent.
    async fn launch_script(&self, script: &str) -> Uuid {
        let meta = self.tmux.meta();
        self.tmux.launch_script(&meta, script, &[]);
        self.terminals.refresh().await;
        meta.terminal_id
    }

    async fn handshake(
        &self,
        id: impl std::fmt::Display,
        headers: &[(&'static str, &str)],
        socket: TcpSocket,
    ) -> Result<WebSocketStream<TcpStream>, Error> {
        let url = format!("ws://{}/ws/terminals/{id}", self.address);
        let mut request = url.into_client_request().unwrap();
        for (name, value) in headers {
            request.headers_mut().insert(*name, value.parse().unwrap());
        }
        let stream = socket.connect(self.address).await.unwrap();
        let (client, response) = tokio_tungstenite::client_async(request, stream).await?;
        assert_eq!(response.headers()["sec-websocket-protocol"], PROTOCOL);
        Ok(client)
    }

    /// Opens a socket like the browser does, without sending a size yet.
    async fn connect(&self, id: impl std::fmt::Display) -> Client {
        let protocols = format!("{}, {PROTOCOL}", token_protocol(TOKEN));
        let headers = [("sec-websocket-protocol", protocols.as_str())];
        let socket = TcpSocket::new_v4().unwrap();
        Client(self.handshake(id, &headers, socket).await.unwrap())
    }

    async fn view(&self, id: Uuid) -> Client {
        let mut client = self.connect(id).await;
        client.text(RESIZE).await;
        client
    }

    /// The PIDs of the `tmux attach` processes.
    fn attach_clients(&self) -> Vec<u32> {
        let clients = self.tmux.query(&["list-clients", "-F", "#{client_pid}"]);
        clients.lines().map(|pid| pid.parse().unwrap()).collect()
    }
}

fn token_protocol(token: &str) -> String {
    let hex: String = token.bytes().map(|byte| format!("{byte:02x}")).collect();
    format!("deskloft.control.{hex}")
}

fn status_of(result: Result<WebSocketStream<TcpStream>, Error>) -> StatusCode {
    match result {
        Err(Error::Http(response)) => response.status(),
        other => panic!("expected an HTTP error, got {other:?}"),
    }
}

/// The browser's side of a socket.
struct Client(WebSocketStream<TcpStream>);

impl Client {
    async fn text(&mut self, text: &str) {
        self.0.send(Frame::text(text)).await.unwrap();
    }

    async fn keys(&mut self, keys: &str) {
        self.0.send(Frame::binary(keys.as_bytes().to_vec())).await.unwrap();
    }

    async fn next(&mut self) -> Option<Result<Frame, Error>> {
        timeout(WAIT_LIMIT, self.0.next()).await.expect("nothing received in time")
    }

    /// Reads until `text` has appeared, and returns everything read.
    async fn read_until(&mut self, text: &str) -> String {
        let mut seen = String::new();
        while !seen.contains(text) {
            match timeout(WAIT_LIMIT, self.0.next()).await {
                Ok(Some(Ok(Frame::Binary(bytes)))) => seen += &String::from_utf8_lossy(&bytes),
                other => panic!("no {text:?} in {seen:?} before {other:?}"),
            }
        }
        seen
    }

    /// Reads until the hub closes the socket, and returns the code.
    async fn close_code(mut self) -> u16 {
        loop {
            match self.next().await {
                Some(Ok(Frame::Close(Some(frame)))) => return frame.code.into(),
                Some(Ok(_)) => {}
                other => panic!("no close code before {other:?}"),
            }
        }
    }
}

async fn wait_until(what: &str, mut ready: impl FnMut() -> bool) {
    let waiting = async {
        while !ready() {
            sleep(Duration::from_millis(20)).await;
        }
    };
    timeout(WAIT_LIMIT, waiting).await.unwrap_or_else(|_| panic!("timed out: {what}"));
}
