//! `/ws/terminals/{id}`: connects one browser terminal to a launched agent. Terminal bytes are
//! unredacted. They only pass through here, and nothing in this file may log them.

pub mod viewers;

use std::time::Duration;

use axum::extract::ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade};
use axum::response::Response;
use futures_util::{Sink, SinkExt, Stream, StreamExt};
use serde::Deserialize;
use tokio::sync::{mpsc, oneshot};
use tokio::time::{sleep, timeout};
use tracing::{info, warn};
use uuid::Uuid;

use self::viewers::{Place, Viewers};
use crate::terminal::attach::{Attachment, Size};
use crate::terminal::tmux::TerminalMeta;
use crate::terminal::{Terminals, TerminalStatus};

pub const PROTOCOL: &str = "deskloft.terminal.v1";
/// For one message from the client.
const MAX_MESSAGE_BYTES: usize = 64 * 1024;

/// Why the hub closes a socket. Clients read the code.
#[derive(Debug, Clone, Copy, PartialEq)]
struct End {
    code: u16,
    reason: &'static str,
}

const DETACHED: End = End { code: 1000, reason: "detached" };
const HUB_STOPS: End = End { code: 1001, reason: "the hub stops" };
const FAILED: End = End { code: 1011, reason: "cannot attach" };
const PROTOCOL_ERROR: End = End { code: 4000, reason: "protocol error" };
const NO_TERMINAL: End = End { code: 4004, reason: "unknown or lost terminal" };
const BLOCKED: End = End { code: 4008, reason: "too slow" };
const TOO_MANY: End = End { code: 4009, reason: "too many viewers" };

/// `None` when the client left by itself.
type Ended = Option<End>;

/// The only text message, sent by the client.
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
enum ClientMessage {
    Resize { cols: u64, rows: u64 },
}

/// Accepts the upgrade, or returns `None` if the client does not offer `PROTOCOL`. An unknown
/// terminal is reported after the upgrade, because browsers hide HTTP errors.
pub fn upgrade(
    socket: WebSocketUpgrade,
    terminals: Terminals,
    viewers: Viewers,
    terminal_id: Option<Uuid>,
) -> Option<Response> {
    // Only this protocol is selected, so the response cannot repeat the token.
    let socket = socket
        .protocols([PROTOCOL])
        .max_message_size(MAX_MESSAGE_BYTES)
        .max_frame_size(MAX_MESSAGE_BYTES);
    socket.selected_protocol()?;
    let serve = move |socket| serve(socket, terminals, viewers, terminal_id);
    Some(socket.on_upgrade(serve))
}

async fn serve(
    mut socket: WebSocket,
    terminals: Terminals,
    viewers: Viewers,
    terminal_id: Option<Uuid>,
) {
    // The hub waits for the place when it stops, so it is kept until the socket is closed.
    let (ended, _place) = match admit(&terminals, &viewers, terminal_id).await {
        Ok((meta, place)) => (view(&mut socket, &terminals, &viewers, &meta).await, Some(place)),
        Err(end) => (Some(end), None),
    };
    say_goodbye(&mut socket, ended, &viewers).await;
}

async fn admit(
    terminals: &Terminals,
    viewers: &Viewers,
    terminal_id: Option<Uuid>,
) -> Result<(TerminalMeta, Place), End> {
    let meta = find(terminals, terminal_id.ok_or(NO_TERMINAL)?).await.ok_or(NO_TERMINAL)?;
    let place = viewers.join(meta.terminal_id).ok_or(TOO_MANY)?;
    Ok((meta, place))
}

/// The terminal, if it still has a screen to show.
async fn find(terminals: &Terminals, terminal_id: Uuid) -> Option<TerminalMeta> {
    let terminal = terminals.get(terminal_id).await?;
    (terminal.status != TerminalStatus::Lost).then_some(terminal.meta)
}

/// Attaches the client and serves it until either side ends.
async fn view(
    socket: &mut WebSocket,
    terminals: &Terminals,
    viewers: &Viewers,
    meta: &TerminalMeta,
) -> Ended {
    let sized = tokio::select! {
        sized = timeout(viewers.limits.first_resize, first_size(socket)) => sized,
        () = viewers.stopping() => return Some(HUB_STOPS),
    };
    let size = match sized {
        Ok(Ok(size)) => size,
        Ok(Err(ended)) => return ended,
        Err(_) => return Some(PROTOCOL_ERROR),
    };
    // Not interrupted when the hub stops, so that no client starts unnoticed.
    let Some((attachment, output)) = attach(terminals, meta, size).await else {
        return Some(FAILED);
    };
    let log = AttachLog::new(meta);
    let relayed = tokio::select! {
        relayed = relay(socket, &attachment, output, viewers.limits.blocked) => relayed,
        () = viewers.stopping() => Relayed::Ended(Some(HUB_STOPS)),
    };
    attachment.close().await;
    drop(log);
    match relayed {
        Relayed::Ended(ended) => ended,
        Relayed::ClientExited => tokio::select! {
            end = after_exit(terminals, meta.terminal_id) => Some(end),
            () = viewers.stopping() => Some(HUB_STOPS),
        },
    }
}

/// The attach client ends by itself when its session ends, or when someone detaches it.
async fn after_exit(terminals: &Terminals, terminal_id: Uuid) -> End {
    // Waits for a removal in progress, which ends the session first.
    terminals.refresh().await;
    match find(terminals, terminal_id).await {
        Some(_) => DETACHED,
        None => NO_TERMINAL,
    }
}

async fn attach(
    terminals: &Terminals,
    meta: &TerminalMeta,
    size: Size,
) -> Option<(Attachment, mpsc::Receiver<Vec<u8>>)> {
    let argv = terminals.tmux().attach_argv(meta.terminal_id);
    tokio::task::spawn_blocking(move || Attachment::open(argv, size))
        .await
        .unwrap_or_else(|error| Err(error.into()))
        .inspect_err(|error| {
            let TerminalMeta { terminal_id, agent_kind, .. } = meta;
            warn!(action = "attach", %terminal_id, ?agent_kind, %error, "control failed");
        })
        .ok()
}

async fn first_size(socket: &mut WebSocket) -> Result<Size, Ended> {
    loop {
        match socket.recv().await {
            Some(Ok(Message::Text(text))) => return parse_resize(&text).ok_or(Some(PROTOCOL_ERROR)),
            Some(Ok(Message::Ping(_) | Message::Pong(_))) => {}
            Some(Ok(Message::Close(_))) | None => return Err(None),
            Some(Ok(Message::Binary(_)) | Err(_)) => return Err(Some(PROTOCOL_ERROR)),
        }
    }
}

fn parse_resize(text: &str) -> Option<Size> {
    let ClientMessage::Resize { cols, rows } = serde_json::from_str(text).ok()?;
    Some(Size::clamped(cols, rows))
}

enum Relayed {
    Ended(Ended),
    /// The attach client, not the browser.
    ClientExited,
}

/// Copies bytes both ways. Input that is stuck does not hold up the output.
async fn relay(
    socket: &mut WebSocket,
    attachment: &Attachment,
    output: mpsc::Receiver<Vec<u8>>,
    limit: Duration,
) -> Relayed {
    let (sink, stream) = socket.split();
    let (started, has_started) = oneshot::channel();
    let input = async {
        // Until tmux has set up the PTY, that would echo and translate the input, and turn
        // Ctrl+C into a signal. An error means that the output has ended.
        let _ = timeout(limit, has_started).await;
        receive_input(stream, attachment, limit).await
    };
    tokio::select! {
        relayed = send_output(sink, output, started, limit) => relayed,
        ended = input => Relayed::Ended(ended),
    }
}

async fn send_output(
    mut sink: impl Sink<Message> + Unpin,
    mut output: mpsc::Receiver<Vec<u8>>,
    started: oneshot::Sender<()>,
    limit: Duration,
) -> Relayed {
    let mut started = Some(started);
    while let Some(bytes) = output.recv().await {
        if let Some(started) = started.take() {
            // Fails only if the input has ended.
            let _ = started.send(());
        }
        match timeout(limit, sink.send(Message::Binary(bytes.into()))).await {
            Ok(Ok(())) => {}
            Ok(Err(_)) => return Relayed::Ended(None),
            Err(_) => return Relayed::Ended(Some(BLOCKED)),
        }
    }
    Relayed::ClientExited
}

async fn receive_input(
    mut stream: impl Stream<Item = Result<Message, axum::Error>> + Unpin,
    attachment: &Attachment,
    limit: Duration,
) -> Ended {
    while let Some(message) = stream.next().await {
        let accepted = match message {
            Ok(Message::Binary(bytes)) => match timeout(limit, attachment.write(&bytes)).await {
                Ok(written) => written,
                Err(_) => return Some(BLOCKED),
            },
            Ok(Message::Text(text)) => match parse_resize(&text) {
                Some(size) => attachment.resize(size),
                None => return Some(PROTOCOL_ERROR),
            },
            Ok(Message::Ping(_) | Message::Pong(_)) => Ok(()),
            Ok(Message::Close(_)) => return None,
            // Too large or malformed. If the connection broke, nobody sees the code.
            Err(_) => return Some(PROTOCOL_ERROR),
        };
        if let Err(error) = accepted {
            // Usually the attach client has ended. `send_output` notices that and knows more.
            sleep(limit).await;
            warn!(%error, "an attach client takes no input");
            return Some(FAILED);
        }
    }
    None
}

/// Closes the socket. Waits for the client's answer, because the connection could otherwise
/// be reset before the client has read the code.
async fn say_goodbye(socket: &mut WebSocket, ended: Ended, viewers: &Viewers) {
    let closing = async {
        if let Some(End { code, reason }) = ended {
            let close = CloseFrame { code, reason: reason.into() };
            // Fails if the client is gone.
            let _ = socket.send(Message::Close(Some(close))).await;
        }
        while let Some(Ok(_)) = socket.recv().await {}
    };
    let hub_stopped = async {
        viewers.stopping().await;
        sleep(viewers.limits.hub_stop).await;
    };
    tokio::select! {
        _ = timeout(viewers.limits.blocked, closing) => {}
        () = hub_stopped => {}
    }
}

/// Logs the attachment now, and its end when dropped.
struct AttachLog<'a>(&'a TerminalMeta);

impl<'a> AttachLog<'a> {
    fn new(meta: &'a TerminalMeta) -> Self {
        let TerminalMeta { terminal_id, agent_kind, .. } = meta;
        info!(action = "attach", %terminal_id, ?agent_kind, "control");
        Self(meta)
    }
}

impl Drop for AttachLog<'_> {
    fn drop(&mut self) {
        let TerminalMeta { terminal_id, agent_kind, .. } = self.0;
        info!(action = "detach", %terminal_id, ?agent_kind, "control");
    }
}

#[cfg(test)]
mod tests;
