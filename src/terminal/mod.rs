//! Keeps track of the agents that DeskLoft launched. tmux is the source of truth, so a
//! restarted hub finds its terminals again.

pub mod attach;
mod bindings;
mod environment;
pub mod launch;
pub mod tmux;

use std::collections::BTreeMap;
use std::ffi::OsString;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use chrono::Utc;
use serde::{Deserialize, Serialize};
use tokio::sync::{Mutex, RwLock};
use tokio::time::timeout;
use uuid::Uuid;

use self::launch::{available_agents, launch_spec, resolve_folder, LaunchError, LaunchSpec};
use self::tmux::{Listing, Pane, TerminalMeta, Tmux};
use crate::launch_key::LaunchKey;
use crate::model::AgentKind;
use crate::process::is_running;

/// Exited and lost terminals count too, because they still occupy a desk.
pub const MAX_TERMINALS: usize = 32;
/// How often the hub calls `Terminals::refresh`.
pub const REFRESH_INTERVAL: Duration = Duration::from_secs(2);
/// For each tmux call. `Tmux::kill` alone may take a little over 4 seconds.
const TIME_LIMIT: Duration = Duration::from_secs(10);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TerminalStatus {
    Running,
    /// The agent has ended and its last screen is still there.
    Exited,
    /// tmux no longer has the session.
    Lost,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Terminal {
    pub meta: TerminalMeta,
    /// Only for running terminals, because the PID of an ended agent may be reused.
    pub pid: Option<u32>,
    pub status: TerminalStatus,
}

/// What can be launched now.
pub struct LaunchOptions {
    /// Whether a supported tmux is installed.
    pub tmux: bool,
    pub agents: Vec<AgentKind>,
    pub folders: Vec<String>,
}

/// A launch that passed the checks and can start.
pub struct PreparedLaunch {
    id: Uuid,
    kind: AgentKind,
    workspace: PathBuf,
    spec: LaunchSpec,
}

impl PreparedLaunch {
    /// The real path of the folder.
    pub fn workspace(&self) -> &Path {
        &self.workspace
    }
}

type Registry = BTreeMap<Uuid, Terminal>;

/// Where agents and `~` are looked up.
#[derive(Clone)]
struct Environment {
    path: OsString,
    home: PathBuf,
}

/// The launched terminals. Clones share the same state.
#[derive(Clone)]
pub struct Terminals {
    inner: Arc<Inner>,
}

struct Inner {
    tmux: Tmux,
    environment: Environment,
    /// Held during `launch`, `remove` and `refresh`, so that a stale listing cannot drop a new
    /// terminal. Contains the last listing failure, to log it only once.
    operation: Mutex<Option<String>>,
    /// Held by the thread that lists, even after its time is up. This keeps repeated
    /// refreshes from piling up threads when tmux hangs.
    listing: Arc<Mutex<()>>,
    /// Written only while `operation` is held, and never locked during a tmux call.
    known: RwLock<Registry>,
}

impl Terminals {
    /// Agents are looked up with the hub's own `PATH` and `HOME`.
    pub fn new(tmux: Tmux) -> Self {
        let variable = |name| std::env::var_os(name).unwrap_or_default();
        let environment = Environment {
            path: variable("PATH"),
            home: variable("HOME").into(),
        };
        Self::with_environment(tmux, environment)
    }

    fn with_environment(tmux: Tmux, environment: Environment) -> Self {
        Self {
            inner: Arc::new(Inner {
                tmux,
                environment,
                operation: Mutex::new(None),
                listing: Arc::default(),
                known: RwLock::default(),
            }),
        }
    }

    pub fn tmux(&self) -> &Tmux {
        &self.inner.tmux
    }

    /// Looks for tmux and the agents, and keeps the first `limit` of `folders` that exist.
    pub async fn launch_options(
        &self,
        folders: Vec<String>,
        limit: usize,
    ) -> io::Result<LaunchOptions> {
        let Environment { path, home } = self.inner.environment.clone();
        run_blocking(TIME_LIMIT, move || LaunchOptions {
            tmux: Tmux::version_ok(),
            agents: available_agents(&path),
            folders: folders
                .into_iter()
                .filter(|folder| resolve_folder(folder, &home).is_ok())
                .take(limit)
                .collect(),
        })
        .await
    }

    /// Does not wait for tmux.
    pub async fn get(&self, id: Uuid) -> Option<Terminal> {
        self.inner.known.read().await.get(&id).cloned()
    }

    /// Asks tmux for the current state and returns all terminals, oldest first. They stay
    /// as they are if tmux cannot answer.
    pub async fn refresh(&self) -> Vec<Terminal> {
        let mut last_failure = self.inner.operation.lock().await;
        self.update(&mut last_failure).await;
        self.all().await
    }

    /// The terminals as last seen, oldest first. Does not wait for tmux.
    pub async fn all(&self) -> Vec<Terminal> {
        let mut terminals: Vec<_> = self.inner.known.read().await.values().cloned().collect();
        terminals.sort_by_key(|terminal| (terminal.meta.launched_at, terminal.meta.terminal_id));
        terminals
    }

    /// Checks whether an agent can start in `folder` as the terminal `id`, which must be new.
    pub async fn prepare_launch(
        &self,
        id: Uuid,
        kind: AgentKind,
        folder: &str,
    ) -> Result<PreparedLaunch, LaunchError> {
        let environment = self.inner.environment.clone();
        let folder = folder.to_owned();
        run_blocking(TIME_LIMIT, move || prepare(&environment, kind, &folder, id))
            .await
            .map_err(checks_failure)?
    }

    /// Starts the agent. If this times out but the agent did start, the next refresh finds it.
    pub async fn start(&self, launch: PreparedLaunch) -> Result<Terminal, LaunchError> {
        let PreparedLaunch { id, kind, workspace, spec } = launch;
        let mut last_failure = self.inner.operation.lock().await;
        if self.inner.known.read().await.len() >= MAX_TERMINALS {
            return Err(LaunchError::TooManyTerminals);
        }
        // Only Claude Code reports through hooks. The others are read from their logs.
        let key = (kind == AgentKind::ClaudeCode).then(LaunchKey::generate);
        let meta = TerminalMeta {
            terminal_id: id,
            agent_kind: kind,
            workspace,
            launched_at: Utc::now(),
            agent_session_id: spec.agent_session_id,
            key_hash: key.as_ref().map(LaunchKey::hash),
        };
        let launched = Terminal {
            meta: meta.clone(),
            pid: None,
            status: TerminalStatus::Running,
        };
        let tmux = self.inner.tmux.clone();
        run_blocking(TIME_LIMIT, move || tmux.launch(&meta, &spec.argv, key.as_ref()))
            .await
            .and_then(|result| result)
            .map_err(launch_failure)?;

        self.inner.known.write().await.insert(id, launched.clone());
        // Adds the PID. The agent runs even if this fails.
        self.update(&mut last_failure).await;
        Ok(self.get(id).await.unwrap_or(launched))
    }

    /// Ends the agent and forgets the terminal. Returns false if the terminal is unknown.
    /// After an error the terminal is still there, so this can be tried again.
    pub async fn remove(&self, id: Uuid) -> io::Result<bool> {
        let _operation = self.inner.operation.lock().await;
        let Some(terminal) = self.get(id).await else {
            return Ok(false);
        };
        let tmux = self.inner.tmux.clone();
        run_blocking(TIME_LIMIT, move || {
            tmux.kill(id)?;
            // `kill` also succeeds when an earlier attempt ended the session but not the agent.
            terminal.pid.map_or(Ok(()), confirm_ended)
        })
        .await??;
        self.inner.known.write().await.remove(&id);
        Ok(true)
    }

    /// Brings the known terminals up to date. The caller holds `operation`.
    async fn update(&self, last_failure: &mut Option<String>) {
        let listing = self.list().await;
        let failure = listing.as_ref().err().map(describe_failure);
        if is_new_failure(last_failure.as_deref(), failure.as_deref()) {
            let reason = failure.as_deref().unwrap_or_default();
            tracing::warn!(reason, "cannot list the launched terminals");
        }
        *last_failure = failure;
        let mut known = self.inner.known.write().await;
        *known = apply_listing(&known, listing);
    }

    async fn list(&self) -> io::Result<Listing> {
        let slot = self
            .inner
            .listing
            .clone()
            .try_lock_owned()
            .map_err(|_| timed_out())?;
        let tmux = self.inner.tmux.clone();
        run_blocking(TIME_LIMIT, move || {
            let _slot = slot;
            tmux.list()
        })
        .await?
    }
}

/// The checks that do not depend on other terminals. Blocks.
fn prepare(
    environment: &Environment,
    kind: AgentKind,
    folder: &str,
    id: Uuid,
) -> Result<PreparedLaunch, LaunchError> {
    if !Tmux::version_ok() {
        return Err(LaunchError::TmuxMissing);
    }
    let spec = launch_spec(kind, id, &environment.path)?;
    let workspace = resolve_folder(folder, &environment.home)?;
    Ok(PreparedLaunch { id, kind, workspace, spec })
}

/// The terminals after tmux's answer. An error says nothing about them, so they stay as
/// they are.
fn apply_listing(known: &Registry, listing: io::Result<Listing>) -> Registry {
    let panes = match listing {
        Ok(Listing::Panes(panes)) => panes,
        Ok(Listing::NoServer) => Vec::new(),
        Err(_) => return known.clone(),
    };
    let lost = known.iter().map(|(id, terminal)| {
        let terminal = Terminal {
            meta: terminal.meta.clone(),
            pid: None,
            status: TerminalStatus::Lost,
        };
        (*id, terminal)
    });
    // Later entries replace earlier ones, so only missing terminals stay lost.
    let listed = panes
        .into_iter()
        .map(|pane| (pane.meta.terminal_id, listed_terminal(pane)));
    lost.chain(listed).collect()
}

fn listed_terminal(pane: Pane) -> Terminal {
    let (pid, status) = if pane.dead {
        (None, TerminalStatus::Exited)
    } else {
        (Some(pane.pid), TerminalStatus::Running)
    };
    Terminal {
        meta: pane.meta,
        pid,
        status,
    }
}

fn confirm_ended(pid: u32) -> io::Result<()> {
    match is_running(pid) {
        Some(false) => Ok(()),
        Some(true) => Err(io::Error::other(format!("process {pid} still runs"))),
        None => Err(io::Error::other(format!("cannot check process {pid}"))),
    }
}

/// Whether to log `failure`, given the result of the previous listing.
fn is_new_failure(previous: Option<&str>, failure: Option<&str>) -> bool {
    failure.is_some() && failure != previous
}

fn describe_failure(error: &io::Error) -> String {
    match error.kind() {
        io::ErrorKind::NotFound => LaunchError::TmuxMissing.to_string(),
        _ => error.to_string(),
    }
}

/// For the checks before a launch, which start nothing.
fn checks_failure(error: io::Error) -> LaunchError {
    match error.kind() {
        io::ErrorKind::TimedOut => LaunchError::ChecksTimedOut,
        _ => launch_failure(error),
    }
}

fn launch_failure(error: io::Error) -> LaunchError {
    LaunchError::TmuxFailed(error.to_string())
}

fn timed_out() -> io::Error {
    io::Error::new(io::ErrorKind::TimedOut, "no answer in time")
}

/// Runs blocking work on its own thread. After `limit` the caller gets an error, but the
/// work itself cannot be stopped and may still finish.
pub(crate) async fn run_blocking<T: Send + 'static>(
    limit: Duration,
    work: impl FnOnce() -> T + Send + 'static,
) -> io::Result<T> {
    timeout(limit, tokio::task::spawn_blocking(work))
        .await
        .map_err(|_| timed_out())?
        .map_err(io::Error::other)
}

#[cfg(test)]
pub(crate) mod tests;
