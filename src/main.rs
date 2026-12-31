mod antigravity;
mod auth;
mod calls;
mod classify;
mod claude;
mod claude_sessions;
mod codex;
mod command_summary;
mod control;
mod control_socket;
mod demo;
mod desk;
mod follow;
mod framing;
mod git;
mod hook;
mod hook_check;
mod hook_token;
mod hub;
mod install;
mod jas;
mod launch_key;
mod listener;
mod logging;
mod model;
mod origin;
mod pi;
mod process;
mod redact;
mod server;
mod sources;
mod state;
mod tail;
mod terminal;
#[cfg(test)]
mod test_stub;
mod unconfirmed;
mod watch;

use std::io::{self, IsTerminal};
use std::path::PathBuf;

use clap::{Parser, Subcommand};
use tracing::warn;

const DEFAULT_PORT: u16 = 4517;
const EXIT_FAILURE: i32 = 1;
const EXIT_USAGE: i32 = 2;

#[derive(Parser, Debug)]
#[command(name = "deskloft", version, about = "3D virtual office loft for AI coding agents")]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand, Debug)]
enum Commands {
    /// Run the DeskLoft Hub server (WebSocket state aggregator + 3D web UI)
    Hub(hub::HubArgs),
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

        /// Ask before installing, only if hooks are missing or outdated and a terminal is attached
        #[arg(long, conflicts_with_all = ["write", "remove"])]
        ask: bool,
    },
    /// Run as a remote telemetry Node pushing local agent events to a Hub (Phase 2)
    Node {
        /// Target Hub URL, e.g. http://192.168.1.10:4517
        #[arg(long)]
        hub: String,

        /// Bearer token matching the Hub's DESKLOFT_TOKEN
        #[arg(long, env = "DESKLOFT_TOKEN", hide_env_values = true)]
        token: String,
    },
}

fn main() {
    logging::init();

    let cli = Cli::parse();

    match cli.command {
        Commands::Hub(args) => {
            let control_token = args
                .check(control::token_from_env())
                .unwrap_or_else(|error| exit_with(EXIT_USAGE, &error));
            if let Err(error) = hub::run(args, control_token) {
                exit_with(EXIT_FAILURE, &error);
            }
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
            ask,
        } => {
            let options = install::Options {
                settings,
                port,
                token: token.filter(|token| !token.is_empty()),
                token_file: hook_token::default_path(port),
                remove,
                write,
            };
            let result = if ask {
                let terminal = io::stdin().is_terminal() && io::stdout().is_terminal();
                hook_check::offer(options, terminal, &mut io::stdin().lock())
            } else {
                install::run(options)
            };
            if let Err(error) = result {
                exit_with(EXIT_FAILURE, &error);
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

fn exit_with(code: i32, error: &str) -> ! {
    eprintln!("error: {error}");
    std::process::exit(code);
}
