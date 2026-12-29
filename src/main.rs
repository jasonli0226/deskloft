mod demo;
mod model;
mod origin;
mod redact;
mod server;
mod state;

use std::net::SocketAddr;
use std::path::Path;
use std::time::Duration;

use chrono::Utc;
use clap::{Parser, Subcommand};
use tracing::{info, warn};

use crate::demo::spawn_demo_simulator;
use crate::server::{build_router, AppState};
use crate::state::LabStore;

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
        #[arg(long, default_value_t = 4317)]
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

        /// Optional directory of built web assets (defaults to ./web/dist if present)
        #[arg(long)]
        static_dir: Option<String>,
    },
    /// Run as a remote telemetry Node pushing local agent events to a Hub (Phase 2)
    Node {
        /// Target Hub URL, e.g. http://192.168.1.10:4317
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

            let store = LabStore::new(demo);
            if demo {
                info!("starting synthetic multi-agent demo simulator");
                spawn_demo_simulator(store.clone());
            }

            // Periodic stale session sweeper
            let sweep_store = store.clone();
            tokio::spawn(async move {
                let mut interval = tokio::time::interval(Duration::from_secs(5));
                loop {
                    interval.tick().await;
                    sweep_store.sweep_stale(Utc::now()).await;
                }
            });

            let resolved_static = static_dir.or_else(|| {
                if Path::new("web/dist/index.html").exists() {
                    Some("web/dist".to_string())
                } else {
                    None
                }
            });

            let host_name = hostname::get()
                .ok()
                .and_then(|s| s.into_string().ok())
                .unwrap_or_else(|| "localhost".to_string());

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
        Commands::Node { hub, token: _ } => {
            warn!(
                %hub,
                "Node mode adapters are scheduled for Phase 2; use `deskloft hub --demo` or POST /api/v1/events for now"
            );
        }
    }
}

async fn shutdown_signal() {
    let _ = tokio::signal::ctrl_c().await;
    info!("received Ctrl-C, shutting down DeskLoft");
}
