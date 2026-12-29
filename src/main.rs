mod antigravity;
mod classify;
mod claude;
mod codex;
mod command_summary;
mod demo;
mod follow;
mod git;
mod hook;
mod hook_token;
mod install;
mod jas;
mod model;
mod origin;
mod pi;
mod process;
mod redact;
mod server;
mod state;
mod tail;
// The control API will use this; nothing calls it yet.
#[allow(dead_code)]
mod terminal;
mod watch;

use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::time::Duration;

use chrono::Utc;
use clap::{Parser, Subcommand};
use tracing::{info, warn};

use crate::demo::spawn_demo_simulator;
use crate::server::{build_router, AppState};
use crate::state::{LabStore, LocalProcesses};

const DEFAULT_PORT: u16 = 4517;
const SWEEP_INTERVAL: Duration = Duration::from_secs(5);

#[derive(Parser, Debug)]
#[command(name = "deskloft", version, about = "3D virtual office loft for AI coding agents")]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand, Debug)]
enum Commands {
    /// Run the DeskLoft Hub server (WebSocket state aggregator + 3D web UI)
    Hub {
        /// Port to bind
        #[arg(long, default_value_t = DEFAULT_PORT)]
        port: u16,

        /// Expose on all interfaces (0.0.0.0) for LAN/Tailscale access. Requires --token.
        #[arg(long, default_value_t = false)]
        lan: bool,

        /// Bearer token required for API and WebSocket access (mandatory when --lan is enabled)
        #[arg(long, env = "DESKLOFT_TOKEN")]
        token: Option<String>,

        /// Spawn 4 simulated coding agents (Claude Code, Codex, Antigravity, Pi Agent)
        #[arg(long, default_value_t = false)]
        demo: bool,

        /// Do not read local agent transcripts (Antigravity, Codex, jas, Pi)
        #[arg(long, default_value_t = false)]
        no_watch: bool,

        /// Optional directory of built web assets (defaults to ./web/dist if present)
        #[arg(long)]
        static_dir: Option<String>,
    },
    /// Forward one Claude Code hook payload from stdin to the local hub
    Hook {
        /// Port of the local hub
        #[arg(long, default_value_t = DEFAULT_PORT)]
        port: u16,

        /// Bearer token, when the hub requires one
        #[arg(long, env = "DESKLOFT_TOKEN", hide_env_values = true)]
        token: Option<String>,

        /// Report delivery problems on stderr
        #[arg(long)]
        verbose: bool,
    },
    /// Register `deskloft hook` in Claude Code settings (dry run unless --write)
    InstallHooks {
        /// Port of the local hub
        #[arg(long, default_value_t = DEFAULT_PORT)]
        port: u16,

        /// Settings file (defaults to ~/.claude/settings.json)
        #[arg(long)]
        settings: Option<PathBuf>,

        /// Hub token to store for the hooks in a file only you can read
        #[arg(long, env = "DESKLOFT_TOKEN", hide_env_values = true)]
        token: Option<String>,

        /// Remove DeskLoft hooks instead of adding them
        #[arg(long)]
        remove: bool,

        /// Apply the change (the file is replaced atomically)
        #[arg(long)]
        write: bool,
    },
    /// Run as a remote telemetry Node pushing local agent events to a Hub (Phase 2)
    Node {
        /// Target Hub URL, e.g. http://192.168.1.10:4517
        #[arg(long)]
        hub: String,

        /// Bearer token matching the Hub's DESKLOFT_TOKEN
        #[arg(long, env = "DESKLOFT_TOKEN")]
        token: String,
    },
}

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "deskloft=info,tower_http=warn".into()),
        )
        .init();

    let cli = Cli::parse();

    match cli.command {
        Commands::Hub {
            port,
            lan,
            token,
            demo,
            no_watch,
            static_dir,
        } => {
            if lan && token.as_deref().unwrap_or("").is_empty() {
                eprintln!(
                    "error: --lan requires a bearer token via --token or DESKLOFT_TOKEN"
                );
                std::process::exit(2);
            }

            let bind_ip = if lan { [0, 0, 0, 0] } else { [127, 0, 0, 1] };
            let addr = SocketAddr::from((bind_ip, port));

            let store = LabStore::with_lan(demo, lan);
            if demo {
                info!("starting synthetic multi-agent demo simulator");
                spawn_demo_simulator(store.clone());
            }

            if !demo && !no_watch {
                if let Some(sessions) = jas::sessions_dir() {
                    let logs = jas::JasLogs::new(sessions, hook::host_name());
                    tokio::spawn(watch::watch(store.clone(), logs));
                }
                if let Some(sessions) = codex::sessions_dir() {
                    let logs = codex::CodexLogs::new(sessions, hook::host_name());
                    tokio::spawn(watch::watch(store.clone(), logs));
                }
                if let Some(sessions) = pi::sessions_dir() {
                    let logs = pi::PiLogs::new(sessions, hook::host_name());
                    tokio::spawn(watch::watch(store.clone(), logs));
                }
                for root in antigravity::data_dirs() {
                    tokio::spawn(watch::watch(
                        store.clone(),
                        antigravity::Watcher::new(root, hook::host_name()),
                    ));
                }
            }

            // Periodic stale session sweeper
            let sweep_store = store.clone();
            tokio::spawn(sweep_periodically(sweep_store));

            let resolved_static = static_dir.or_else(|| {
                if Path::new("web/dist/index.html").exists() {
                    Some("web/dist".to_string())
                } else {
                    None
                }
            });

            let host_name = hook::host_name();

            let app = build_router(
                AppState {
                    store,
                    auth_token: token,
                },
                resolved_static,
            );

            info!(host = %host_name, %addr, "DeskLoft hub listening");
            let listener = tokio::net::TcpListener::bind(addr)
                .await
                .expect("failed to bind TCP listener");

            axum::serve(listener, app)
                .with_graceful_shutdown(shutdown_signal())
                .await
                .expect("server exited unexpectedly");
        }
        Commands::Hook {
            port,
            token,
            verbose,
        } => hook::run(port, token.as_deref(), verbose),
        Commands::InstallHooks {
            port,
            settings,
            token,
            remove,
            write,
        } => {
            let options = install::Options {
                settings,
                port,
                token: token.filter(|token| !token.is_empty()),
                token_file: hook_token::default_path(port),
                remove,
                write,
            };
            if let Err(error) = install::run(options) {
                eprintln!("error: {error}");
                std::process::exit(1);
            }
        }
        Commands::Node { hub, token: _ } => {
            warn!(
                %hub,
                "Node mode adapters are scheduled for Phase 2; use `deskloft hub --demo` or POST /api/v1/events for now"
            );
        }
    }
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

async fn shutdown_signal() {
    let _ = tokio::signal::ctrl_c().await;
    info!("received Ctrl-C, shutting down DeskLoft");
}
