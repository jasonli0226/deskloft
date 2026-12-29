# DeskLoft

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Rust](https://img.shields.io/badge/Rust-2021-orange.svg?logo=rust&logoColor=white)](Cargo.toml)
[![Three.js / R3F](https://img.shields.io/badge/3D-React%20Three%20Fiber-111111.svg?logo=threedotjs&logoColor=white)](web/package.json)
[![Platforms](https://img.shields.io/badge/platform-Linux%20%7C%20macOS-lightgrey.svg)](docs/setup-guide.md)
[![Local-First](https://img.shields.io/badge/architecture-local--first-2ea44f.svg)](#security-defaults)

<!-- Dynamic badges to enable once the repository is public and CI/Release workflows are added:
[![CI](https://github.com/jasonli0226/deskloft/actions/workflows/ci.yml/badge.svg)](https://github.com/jasonli0226/deskloft/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/jasonli0226/deskloft)](https://github.com/jasonli0226/deskloft/releases)
[![GitHub Stars](https://img.shields.io/github/stars/jasonli0226/deskloft?style=social)](https://github.com/jasonli0226/deskloft/stargazers)
-->

Local-first, LAN-capable 3D virtual office loft where your AI coding agents (**Claude Code**, **Codex CLI**, **Google Antigravity**, **`jas`**, **Pi Agent**, and custom harnesses) sit together at desks and animate in real time as they work.

## Supported Agents

| Agent | Integration | Setup |
| :--- | :--- | :--- |
| **Claude Code** | Lifecycle & tool hooks (`deskloft hook`) | One-time `deskloft install-hooks --write` |
| **Codex CLI** | Read-only `~/.codex/sessions` watcher | Zero setup |
| **Google Antigravity** | Read-only `~/.gemini/` transcript & summary DB watcher | Zero setup |
| **`jas` (`jas-agent`)** | Read-only `~/.jas/sessions` event watcher | Zero setup |
| **Pi Agent (`pi`)** | Read-only `~/.pi/agent/sessions` watcher | Zero setup |
| **Custom / Any Agent** | Canonical HTTP webhook (`POST /api/v1/events`) | Push JSON events |

## Architecture

- **Rust Hub / Node daemon (`src/`)**: `tokio` + `axum` single binary for Ubuntu (Linux) and macOS. Collects agent telemetry, redacts sensitive strings, reduces events into canonical desk states, and broadcasts deltas over WebSockets.
- **3D Web App (`web/`)**: React + TypeScript + Vite + Three.js (`@react-three/fiber`, `@react-three/drei`, `zustand`) rendering a procedural low-poly 3D office loft with zero external `.glb` dependencies.

See [docs/setup-guide.md](docs/setup-guide.md) for the full setup & user manual (installation, all agent setups, UI controls, LAN mode, and troubleshooting), and [docs/design-spec.md](docs/design-spec.md) for the architecture and phased roadmap.

## Quickstart (Demo Mode)

Run the Rust hub with the built-in multi-agent simulator (`--demo`):

```bash
cargo run -- hub --demo
```

In a second terminal, start the 3D web UI:

```bash
cd web
pnpm install
pnpm dev
```

Open `http://localhost:5173` to watch simulated Claude Code, Codex, Antigravity, and Pi Agent workers animate across the 3D loft.

## Watching Real Claude Code Sessions

```bash
cargo install --path .
deskloft hub                      # in one terminal
deskloft install-hooks            # preview the settings change
deskloft install-hooks --write    # apply it (existing hooks are kept)
```

Desks appear when a session starts or sends its next event. Undo with `deskloft install-hooks --remove --write`. If the hub is not running, hooks do nothing. If the hub uses a token, add `--token <token>` (or set `DESKLOFT_TOKEN`) when you run `install-hooks --write`.

Hooks send only tool names, file paths, web hosts, sub-agent types, and program names such as `cargo test`. Prompts, command arguments, search patterns, and file contents are never sent.

## Watching Antigravity

Nothing to set up. `deskloft hub` reads local Antigravity transcripts under `~/.gemini/` and never changes them. Conversations active in the last 10 minutes appear on start. Use `--no-watch` to turn this off.

Antigravity does not log permission prompts, so a command waiting for permission looks like a running command. Questions the agent asks do show as waiting for approval.

## Watching Codex

Nothing to set up. `deskloft hub` reads the session logs in `~/.codex/sessions` (or `$CODEX_HOME/sessions`) and never changes them. Sub-agents appear next to their parent. `--no-watch` turns this off too.

Codex does not log permission prompts. A command that asks to run outside the sandbox and has no result after 3 seconds is shown as waiting for approval, so a slow command you already approved looks the same until it finishes. Other prompts look like a running tool.

## Watching jas

Nothing to set up. `deskloft hub` reads the event logs in `~/.jas/sessions` (or `$JAS_HOME/sessions`) and never changes them. Chats waiting for your approval are detected within about two seconds. `--no-watch` turns this off too.

## Watching Pi

Nothing to set up. `deskloft hub` reads the session logs in `~/.pi/agent/sessions` (or `$PI_CODING_AGENT_DIR/sessions`) and never changes them. Pi does not log when it exits, so its desk goes offline 10 minutes after the last activity. `--no-watch` turns this off too.

## Approval Alerts

Click **Alerts off** in the top bar to turn alerts on. When an agent waits for approval for more than 1.5 seconds, DeskLoft plays a chime and, if its tab is not focused, shows a browser notification. Clicking the notification selects that desk. The tab must stay open. Notifications need `localhost` or HTTPS; over plain HTTP on a LAN only the chime works.

## Running Tests

```bash
cargo test
cd web && pnpm test && pnpm build
```

## Security Defaults

- `deskloft hub` binds strictly to `127.0.0.1:4517` by default.
- Passing `--lan` requires a bearer token (`--token` or `DESKLOFT_TOKEN`) for event ingestion and WebSocket connections. The web page asks for it; it does not belong in the URL.
- The redactor scrubs home paths, API keys, bearer tokens, and `.env` assignments before events enter state or leave the host.

See [SECURITY.md](SECURITY.md) for the full security model and vulnerability reporting process.

## Documentation & Community

- [Setup & User Manual](docs/setup-guide.md) — installation, agent setups, LAN/Tailscale mode, UI controls, and troubleshooting
- [Design Specification & Roadmap](docs/design-spec.md) — architecture, canonical state machine, inspector spec, and phased roadmap
- [Contributing Guide](CONTRIBUTING.md) — development setup, testing requirements, PR workflow, and adding new agent adapters
- [Security Policy](SECURITY.md) — privacy boundaries, network defaults, and responsible disclosure

## License

Released under the [MIT License](LICENSE).
