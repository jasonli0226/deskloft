//! One viewer of a terminal: `tmux attach`, running in a PTY of its own. It ends with the
//! viewer, and the agent does not notice.

use std::ffi::OsString;
use std::fs::File;
use std::io::{self, ErrorKind, Read, Write};
use std::os::fd::{BorrowedFd, OwnedFd};
use std::os::unix::net::UnixStream;
use std::sync::mpsc as std_mpsc;
use std::sync::{Arc, Mutex, PoisonError};
use std::thread;

use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use tokio::io::unix::AsyncFd;
use tokio::io::Interest;
use tokio::sync::{mpsc, oneshot};

use super::environment::removed_variables;

/// Agent hooks need this one, but a viewer does not.
const HUB_TOKEN_VARIABLE: &str = "DESKLOFT_TOKEN";
/// Describes the terminal that started the hub, not the viewer.
const COLOR_VARIABLE: &str = "COLORTERM";
/// What xterm.js emulates.
const TERM: &str = "xterm-256color";
/// Output that waits for a slow viewer. Once it is full, the PTY is not read any more.
const OUTPUT_CHUNKS: usize = 64;
const CHUNK_BYTES: usize = 16 * 1024;
const COLS: (u64, u64) = (2, 500);
const ROWS: (u64, u64) = (1, 300);

type Client = Box<dyn Child + Send + Sync>;
type Output = mpsc::Receiver<Vec<u8>>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Size {
    pub cols: u16,
    pub rows: u16,
}

impl Size {
    /// The nearest size that tmux and its clients can work with.
    pub fn clamped(cols: u64, rows: u64) -> Self {
        // The limits fit into `u16`.
        Self {
            cols: cols.clamp(COLS.0, COLS.1) as u16,
            rows: rows.clamp(ROWS.0, ROWS.1) as u16,
        }
    }
}

impl From<Size> for PtySize {
    fn from(Size { cols, rows }: Size) -> Self {
        Self { cols, rows, ..Self::default() }
    }
}

/// A running attach client. Dropping this ends and reaps the client, without waiting for it.
pub struct Attachment {
    master: Mutex<Box<dyn MasterPty + Send>>,
    /// Not blocking, because on Linux a blocked write would outlast the client.
    input: Arc<AsyncFd<File>>,
    /// Keeps the client alive; see `start_reaper`.
    client: std_mpsc::Sender<Client>,
    reaped: oneshot::Receiver<()>,
}

impl Attachment {
    /// Runs `argv` in a new PTY. The receiver gets everything it prints, in order, and ends
    /// when the client does. Blocks, and needs a tokio runtime.
    pub fn open(argv: Vec<OsString>, size: Size) -> io::Result<(Self, Output)> {
        let pty = native_pty_system().openpty(size.into()).map_err(io::Error::other)?;
        let reader = pty.master.try_clone_reader().map_err(io::Error::other)?;
        let input = input_of(pty.master.as_ref())?;
        // SAFETY: a `File` keeps its descriptor open and never changes it.
        let input = Arc::new(unsafe { AsyncFd::register(input) }?);
        // Before the client, so that every error from here on ends it.
        let (client, reaped) = start_reaper()?;
        let started = pty.slave.spawn_command(client_command(argv)).map_err(io::Error::other)?;
        client.send(started).map_err(|_| io::Error::other("the reaper has ended"))?;
        let output = start_reader(input.clone(), reader);
        let attachment = Self { master: Mutex::new(pty.master), input, client, reaped };
        Ok((attachment, output))
    }

    /// Types `bytes`. Await each call before the next one to keep the order. Waits as long as
    /// the client does not read, and fails once it has ended.
    pub async fn write(&self, bytes: &[u8]) -> io::Result<()> {
        let mut rest = bytes;
        while !rest.is_empty() {
            let write = |mut input: &File| input.write(rest);
            let written = when_ready(&self.input, Interest::WRITABLE, write).await?;
            if written == 0 {
                return Err(ErrorKind::WriteZero.into());
            }
            rest = &rest[written..];
        }
        Ok(())
    }

    pub fn resize(&self, size: Size) -> io::Result<()> {
        let master = self.master.lock().unwrap_or_else(PoisonError::into_inner);
        master.resize(size.into()).map_err(io::Error::other)
    }

    /// Ends the client like dropping does, and waits until it is gone.
    pub async fn close(self) {
        let Self { client, reaped, .. } = self;
        drop(client);
        // An error also means that the reaper is done.
        let _ = reaped.await;
    }
}

/// `CommandBuilder` copies the hub's environment, so the secrets must be removed here.
fn client_command(argv: Vec<OsString>) -> CommandBuilder {
    let mut command = CommandBuilder::from_argv(argv);
    for name in removed_variables().into_iter().chain([HUB_TOKEN_VARIABLE.into()]) {
        command.env_remove(name);
    }
    command.env_remove(COLOR_VARIABLE);
    command.env("TERM", TERM);
    // Like every other tmux call. The default is the home folder, which may not exist.
    command.cwd(".");
    command
}

/// Not `MasterPty::take_writer`, because that one types a newline and Ctrl+D when it is
/// dropped. The agent could take these for an answer.
fn input_of(master: &dyn MasterPty) -> io::Result<File> {
    let fd = master.as_raw_fd().ok_or(ErrorKind::Unsupported)?;
    // SAFETY: `master` owns the descriptor and outlives this borrow.
    let borrowed = unsafe { BorrowedFd::borrow_raw(fd) };
    // The standard library can only do this for sockets, but it works for any descriptor.
    // It also applies to the other copies of this descriptor.
    let input = UnixStream::from(borrowed.try_clone_to_owned()?);
    input.set_nonblocking(true)?;
    Ok(OwnedFd::from(input).into())
}

/// Starts a thread that takes one client, and ends it when the sender is dropped. Ending may
/// take a moment, so whoever drops the sender must not have to wait.
fn start_reaper() -> io::Result<(std_mpsc::Sender<Client>, oneshot::Receiver<()>)> {
    let (sender, clients) = std_mpsc::channel::<Client>();
    let (done, reaped) = oneshot::channel();
    thread::Builder::new().name("terminal-reaper".into()).spawn(move || {
        if let Ok(mut client) = clients.recv() {
            // Nothing more is sent, so this waits for the drop.
            let _ = clients.recv();
            if let Err(error) = client.kill().and_then(|()| client.wait()) {
                tracing::warn!(%error, "cannot end an attach client");
            }
        }
        // Fails if nobody waits.
        let _ = done.send(());
    })?;
    Ok((sender, reaped))
}

/// Calls `io` until it does not have to wait. `AsyncFd::async_io` would block its thread here:
/// a full PTY still answers "would block" after the client has ended, and counts as ready.
async fn when_ready(
    pty: &AsyncFd<File>,
    interest: Interest,
    mut io: impl FnMut(&File) -> io::Result<usize>,
) -> io::Result<usize> {
    loop {
        let mut guard = pty.ready(interest).await?;
        match io(guard.get_inner()) {
            Err(error) if error.kind() == ErrorKind::Interrupted => {}
            Err(error) if error.kind() == ErrorKind::WouldBlock => {
                let ready = guard.ready();
                if ready.is_write_closed() || ready.is_read_closed() {
                    return Err(ErrorKind::BrokenPipe.into());
                }
                guard.clear_ready();
            }
            result => return result,
        }
    }
}

/// Reads until the client has ended or the receiver is dropped.
fn start_reader(pty: Arc<AsyncFd<File>>, mut reader: Box<dyn Read + Send>) -> Output {
    let (sender, output) = mpsc::channel(OUTPUT_CHUNKS);
    tokio::spawn(async move {
        let mut buffer = vec![0; CHUNK_BYTES];
        loop {
            // Waits here when the viewer is slow, so nothing is lost.
            let Ok(place) = sender.reserve().await else {
                return;
            };
            let read = tokio::select! {
                read = when_ready(&pty, Interest::READABLE, |_| reader.read(&mut buffer)) => read,
                () = sender.closed() => return,
            };
            match read {
                Ok(0) => return,
                Ok(length) => place.send(buffer[..length].to_vec()),
                Err(error) => {
                    tracing::warn!(%error, "cannot read from an attach client");
                    return;
                }
            }
        }
    });
    output
}

#[cfg(test)]
#[path = "attach_tests.rs"]
mod tests;
