//! Runs the hub: checks its options, starts the background tasks and serves until Ctrl-C.

use std::future::Future;
use std::io;
use std::net::SocketAddr;
use std::path::Path;
use std::time::Duration;

use axum::serve::Listener;
use axum::Router;
use chrono::Utc;
use clap::Args;
use tokio::sync::oneshot;
use tracing::{info, warn};

use crate::control::{control_token, Control};
use crate::control_socket::viewers::Viewers;
use crate::demo::spawn_demo_simulator;
use crate::listener::listen;
use crate::server::{build_router, AppState};
use crate::state::{LabStore, LocalProcesses};
use crate::terminal::tmux::Tmux;
use crate::terminal::{Terminals, REFRESH_INTERVAL};
use crate::{
    antigravity, claude_sessions, codex, hook, hook_check, install, jas, pi, process, watch, DEFAULT_PORT,
};

const SWEEP_INTERVAL: Duration = Duration::from_secs(5);
/// After Ctrl-C: how long open requests may take, and then how long blocking work may take.
/// Longer than `Tmux::kill` needs, so a started removal can finish.
const SHUTDOWN_LIMIT: Duration = Duration::from_secs(5);

#[derive(Args, Debug)]
pub struct HubArgs {
    /// Port to bind
    #[arg(long, default_value_t = DEFAULT_PORT)]
    port: u16,

    /// Expose on all interfaces (0.0.0.0) for LAN/Tailscale access. Requires --token.
    #[arg(long, default_value_t = false)]
    lan: bool,

    /// Bearer token required for API and WebSocket access (mandatory when --lan is enabled)
    #[arg(long, env = "DESKLOFT_TOKEN", hide_env_values = true)]
    token: Option<String>,

    /// Let the browser on this machine launch and control agents in tmux. Uses its own token,
    /// from DESKLOFT_CONTROL_TOKEN or else generated and printed. Not available with --lan.
    #[arg(long, default_value_t = false)]
    control: bool,

    /// Spawn 4 simulated coding agents (Claude Code, Codex, Antigravity, Pi Agent)
    #[arg(long, default_value_t = false)]
    demo: bool,

    /// Do not read local agent data (Antigravity, Claude Code sessions, Codex, jas, Pi)
    #[arg(long, default_value_t = false)]
    no_watch: bool,

    /// Optional directory of built web assets (defaults to ./web/dist if present)
    #[arg(long)]
    static_dir: Option<String>,
}

/// The control token, and whether it was generated.
type ControlToken = (String, bool);

impl HubArgs {
    /// The hub token, or `None` if it is blank. A blank one would protect nothing but still
    /// turn off the loopback check in `guard_origin`.
    fn hub_token(&self) -> Option<&str> {
        self.token.as_deref().filter(|token| !token.trim().is_empty())
    }

    /// Checks the options before anything starts. Returns the control token if control is on.
    pub fn check(&self, control_env: Option<String>) -> Result<Option<ControlToken>, String> {
        if self.control && self.lan {
            return Err("--control is for this machine only and cannot be used with --lan".into());
        }
        if self.lan && self.hub_token().is_none() {
            return Err("--lan requires a bearer token via --token or DESKLOFT_TOKEN".into());
        }
        if !self.control {
            return Ok(None);
        }
        // The tmux server is named after the port, so hubs on port 0 would share one.
        if self.port == 0 {
            return Err("--control needs a fixed port and cannot be used with --port 0".into());
        }
        let (token, generated) = control_token(control_env)?;
        if Some(token.as_str()) == self.hub_token() {
            return Err("DESKLOFT_CONTROL_TOKEN must differ from the hub token".into());
        }
        Ok(Some((token, generated)))
    }
}

/// Runs until Ctrl-C. Launched agents keep running afterwards.
pub fn run(args: HubArgs, control_token: Option<ControlToken>) -> Result<(), String> {
    let runtime =
        tokio::runtime::Runtime::new().map_err(|e| format!("cannot start the runtime: {e}"))?;
    let result = runtime.block_on(serve(args, control_token));
    // Dropping the runtime would wait without limit for a tmux client that hangs.
    runtime.shutdown_timeout(SHUTDOWN_LIMIT);
    result
}

async fn serve(args: HubArgs, control_token: Option<ControlToken>) -> Result<(), String> {
    let bind_ip = if args.lan { [0, 0, 0, 0] } else { [127, 0, 0, 1] };
    let addr = SocketAddr::from((bind_ip, args.port));
    // Before anything else, so a second hub on this port does not touch the first one's agents.
    let listener = listen(addr)
        .await
        .map_err(|e| format!("cannot listen on {addr}: {e}"))?;

    let store = LabStore::with_lan(args.demo, args.lan);
    if args.demo {
        info!("starting synthetic multi-agent demo simulator");
        spawn_demo_simulator(store.clone());
    }
    tokio::spawn(sweep_periodically(store.clone()));

    let control = match control_token {
        Some(token) => {
            let terminals = Terminals::new(Tmux::new(format!("deskloft-{}", args.port)));
            Some(start_control(terminals, &store, token).await)
        }
        None => None,
    };
    if !args.demo && !args.no_watch {
        // After the launched agents are known. A quiet one may send no second event for a link.
        spawn_watchers(&store);
        warn_about_hooks(args.port);
    }
    let auth_token = args.hub_token().map(str::to_string);
    let viewers = control.as_ref().map(|control| control.viewers.clone());
    let state = AppState { store, auth_token, control };
    let app = build_router(state, args.static_dir.or_else(default_static_dir));

    info!(host = %hook::host_name(), %addr, "DeskLoft hub listening");
    let stop = {
        let viewers = viewers.clone();
        async move {
            shutdown_signal().await;
            // Now, so that they do not wait for other open requests.
            if let Some(viewers) = viewers {
                viewers.stop();
            }
        }
    };
    let served = serve_until(listener, app, stop, SHUTDOWN_LIMIT).await;
    if let Some(viewers) = viewers {
        close_viewers(&viewers, SHUTDOWN_LIMIT).await;
    }
    served.map_err(|e| format!("the server stopped: {e}"))
}

/// Finds the agents of an earlier hub on this port and gives them desks. Then keeps both up
/// to date.
async fn start_control(
    terminals: Terminals,
    store: &LabStore,
    (token, generated): ControlToken,
) -> Control {
    let options = terminals.launch_options(Vec::new(), 0).await;
    if !options.is_ok_and(|options| options.tmux) {
        warn!("--control needs tmux 3.2 or newer; agents cannot be launched without it");
    }
    terminals.refresh().await;
    store.sync_desks(&terminals).await;
    tokio::spawn(refresh_periodically(store.clone(), terminals.clone()));
    if generated {
        // Not logged, because logs are kept and shared. They go to stderr.
        let _ = std::io::Write::write_fmt(&mut io::stdout(), format_args!("Control token: {token}\n"));
    }
    Control::new(terminals, token)
}

async fn refresh_periodically(store: LabStore, terminals: Terminals) {
    loop {
        tokio::time::sleep(REFRESH_INTERVAL).await;
        terminals.refresh().await;
        store.sync_desks(&terminals).await;
    }
}

fn spawn_watchers(store: &LabStore) {
    if let Some(sessions) = claude_sessions::sessions_dir() {
        let reporter = store.sources.register("Claude Code sessions");
        tokio::spawn(claude_sessions::watch(store.clone(), sessions, reporter));
    }
    if let Some(sessions) = jas::sessions_dir() {
        spawn_source(store, "jas", jas::JasLogs::new(sessions, hook::host_name()));
    }
    if let Some(sessions) = codex::sessions_dir() {
        spawn_source(store, "Codex", codex::CodexLogs::new(sessions, hook::host_name()));
    }
    if let Some(sessions) = pi::sessions_dir() {
        spawn_source(store, "Pi", pi::PiLogs::new(sessions, hook::host_name()));
    }
    for (name, root) in antigravity::data_dirs() {
        spawn_source(store, name, antigravity::Watcher::new(root, hook::host_name()));
    }
}

fn spawn_source(store: &LabStore, name: &'static str, source: impl watch::Source) {
    let reporter = store.sources.register(name);
    tokio::spawn(watch::watch(store.clone(), source, reporter));
}

/// Port 0 stands for a port that is not known here.
fn warn_about_hooks(port: u16) {
    let (Ok(settings), Ok(exe)) = (install::default_settings_path(), std::env::current_exe())
    else {
        return;
    };
    let notice = hook_check::notice(&settings, &exe.to_string_lossy(), port);
    if let Some(notice) = notice.filter(|_| port != 0) {
        warn!("{notice}");
    }
}

fn default_static_dir() -> Option<String> {
    Path::new("web/dist/index.html")
        .exists()
        .then(|| "web/dist".to_string())
}

async fn sweep_periodically(store: LabStore) {
    let host_id = hook::host_name();
    let mut interval = tokio::time::interval(SWEEP_INTERVAL);
    loop {
        interval.tick().await;
        let pids = store.pids_on_host(&host_id).await;
        let live = tokio::task::spawn_blocking(move || process::live_pids(&pids))
            .await
            .ok()
            .flatten();
        let local = live.map(|live| LocalProcesses {
            host_id: host_id.clone(),
            live,
        });
        store.sweep_stale(Utc::now(), local.as_ref()).await;
    }
}

/// Serves until `stop` completes. Open requests then have `limit` to finish.
async fn serve_until(
    listener: impl Listener<Addr = SocketAddr>,
    app: Router,
    stop: impl Future<Output = ()> + Send + 'static,
    limit: Duration,
) -> io::Result<()> {
    let (stopping, stopped) = oneshot::channel();
    let server = axum::serve(listener, app).with_graceful_shutdown(async move {
        stop.await;
        // Fails only if the server has already ended.
        let _ = stopping.send(());
    });
    let time_is_up = async {
        match stopped.await {
            Ok(()) => tokio::time::sleep(limit).await,
            Err(_) => std::future::pending().await,
        }
    };
    tokio::select! {
        result = server => result,
        () = time_is_up => {
            warn!("closed requests that did not finish in time");
            Ok(())
        }
    }
}

/// Closes the terminal sockets, which the server does not count as open requests. Their agents
/// keep running.
async fn close_viewers(viewers: &Viewers, limit: Duration) {
    viewers.stop();
    if tokio::time::timeout(limit, viewers.all_gone()).await.is_err() {
        warn!("left terminal sockets open that did not close in time");
    }
}

async fn shutdown_signal() {
    let _ = tokio::signal::ctrl_c().await;
    info!("received Ctrl-C, shutting down DeskLoft");
}

#[cfg(test)]
mod tests {
    use clap::Parser;
    use tokio::io::AsyncWriteExt;
    use tokio::net::TcpListener;

    use super::*;
    use crate::model::{ActivityState, AgentKind};
    use crate::terminal::tests::{registry, setup};
    use crate::{Cli, Commands};

    const CONTROL_TOKEN: &str = "control-token-0123456789";

    fn hub_args(args: &[&str]) -> HubArgs {
        let cli = Cli::try_parse_from(["deskloft", "hub"].iter().chain(args)).unwrap();
        let Commands::Hub(args) = cli.command else {
            panic!("expected the hub command");
        };
        args
    }

    fn check(args: &[&str], control_env: Option<&str>) -> Result<Option<ControlToken>, String> {
        hub_args(args).check(control_env.map(str::to_string))
    }

    #[test]
    fn control_and_lan_conflict() {
        let error = check(&["--control", "--lan", "--token", "hub"], None).unwrap_err();
        assert!(error.contains("--control") && error.contains("--lan"), "{error}");
    }

    #[test]
    fn port_0_is_only_refused_with_control() {
        let error = check(&["--control", "--port", "0"], Some(CONTROL_TOKEN)).unwrap_err();
        assert!(error.contains("--port 0"), "{error}");
        assert_eq!(check(&["--port", "0"], None), Ok(None));
    }

    #[test]
    fn a_blank_hub_token_counts_as_unset() {
        for blank in ["", " ", "\t \n"] {
            let args = hub_args(&["--token", blank]);
            assert_eq!(args.hub_token(), None, "{blank:?}");
            let error = check(&["--lan", "--token", blank], None).unwrap_err();
            assert!(error.contains("--lan requires"), "{error}");
        }
        assert_eq!(hub_args(&["--token", "hub"]).hub_token(), Some("hub"));
        assert_eq!(check(&["--lan", "--token", "hub"], None), Ok(None));
    }

    #[test]
    fn control_is_off_by_default() {
        assert_eq!(check(&[], Some(CONTROL_TOKEN)), Ok(None));
        // Not even checked, so a leftover variable cannot break an ordinary hub.
        assert_eq!(check(&[], Some("short")), Ok(None));
    }

    #[test]
    fn control_uses_its_own_token() {
        let used = check(&["--control", "--token", "hub"], Some(CONTROL_TOKEN));
        assert_eq!(used, Ok(Some((CONTROL_TOKEN.to_string(), false))));

        let error = check(&["--control", "--token", CONTROL_TOKEN], Some(CONTROL_TOKEN));
        let error = error.unwrap_err();
        assert!(error.contains("DESKLOFT_CONTROL_TOKEN"), "{error}");
        assert!(!error.contains(CONTROL_TOKEN), "{error}");
    }

    #[test]
    fn control_token_has_no_flag() {
        let args = ["deskloft", "hub", "--control-token", CONTROL_TOKEN];
        assert!(Cli::try_parse_from(args).is_err());
    }

    #[tokio::test]
    async fn control_shutdown_does_not_wait_for_a_stuck_request() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut client = tokio::net::TcpStream::connect(listener.local_addr().unwrap())
            .await
            .unwrap();
        // The request never ends.
        client.write_all(b"GET / HTTP/1.1\r\n").await.unwrap();
        let stop = tokio::time::sleep(Duration::from_millis(100));

        let limit = Duration::from_millis(100);
        let served = serve_until(listener, Router::new(), stop, limit);

        let served = tokio::time::timeout(Duration::from_secs(5), served).await;
        served.expect("still waiting").unwrap();
    }

    #[tokio::test]
    async fn a_restarted_hub_has_desks_before_it_serves_and_keeps_them_current() {
        let Some((server, terminals)) = setup() else {
            return;
        };
        let running = terminals.launch(AgentKind::Jas, "~").await.unwrap();
        let store = LabStore::with_lan(false, false);

        let restarted = registry(&server, server.tmux.clone());
        let token = (CONTROL_TOKEN.to_string(), false);
        let control = start_control(restarted, &store, token).await;

        let desks = store.snapshot().await;
        assert_eq!(desks.len(), 1);
        assert_eq!(desks[0].terminal_id, Some(running.meta.terminal_id.to_string()));
        assert_eq!(desks[0].pid, running.pid);

        // Behind the back of the API, so only the periodic task can notice.
        control.terminals.launch(AgentKind::Codex, "~").await.unwrap();
        server.query(&["kill-server"]);
        let deadline = tokio::time::Instant::now() + 5 * REFRESH_INTERVAL;
        loop {
            let desks = store.snapshot().await;
            if desks.len() == 2 && desks.iter().all(|d| d.state == ActivityState::Offline) {
                break;
            }
            assert!(tokio::time::Instant::now() < deadline, "{desks:?}");
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }
}
