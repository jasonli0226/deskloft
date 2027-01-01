<p align="center">
  <img src="docs/assets/banner.svg" alt="DeskLoft — Real-time 3D virtual office loft for your AI coding agents" width="100%" />
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT" /></a>
  <a href="Cargo.toml"><img src="https://img.shields.io/badge/Rust-2021-orange.svg?logo=rust&logoColor=white" alt="Rust" /></a>
  <a href="web/package.json"><img src="https://img.shields.io/badge/3D-React%20Three%20Fiber-111111.svg?logo=threedotjs&logoColor=white" alt="Three.js / R3F" /></a>
  <a href="docs/setup-guide.md"><img src="https://img.shields.io/badge/platform-Linux%20%7C%20macOS-lightgrey.svg" alt="Platforms" /></a>
  <a href="#security-defaults"><img src="https://img.shields.io/badge/architecture-local--first-2ea44f.svg" alt="Local-First" /></a>
</p>

<!-- Dynamic badges to enable once the repository is public and CI/Release workflows are added:
[![CI](https://github.com/jasonli0226/deskloft/actions/workflows/ci.yml/badge.svg)](https://github.com/jasonli0226/deskloft/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/jasonli0226/deskloft)](https://github.com/jasonli0226/deskloft/releases)
[![GitHub Stars](https://github.com/jasonli0226/deskloft/stargazers)](https://github.com/jasonli0226/deskloft/stargazers)
-->

Local-first, LAN-capable 3D virtual office loft where your AI coding agents (**Claude Code**, **Codex CLI**, **Google Antigravity**, **[`jas`](https://github.com/jasonli0226/jas-agent)**, **Pi Agent**, and custom harnesses) sit together at desks and animate in real time as they work.

<p align="center">
  <img src="docs/assets/deskloft-demo.gif" alt="DeskLoft 3D Loft live demo showing articulated chibi human avatars, urgency-sorted Wall Screen, idle lounge animations, Agent Inspector with expandable Timeline, and Evening lighting" width="100%" />
  <br />
  <em>Live demo (<code>scripts/start.sh --demo</code>): Day loft with articulated chibi avatars &amp; urgency Wall Screen &rarr; focused desk + enriched Agent Inspector (Overview &amp; expandable Timeline) &rarr; Evening loft glow.</em>
</p>

## Highlights

- **Procedural 3D office loft:** Articulated chibi human avatars animate per activity (`thinking`, `reading`, `coding`, `terminal`, `browsing`, `waiting_approval`, `error`), walk to the lounge sofa when `idle` (napping with snoring Zzzs, scrolling on a phone, sipping coffee, vibing with headphones, or stretching), spawn tethered sub-agent hot-desk pods with non-overlapping project/task labels, and surface urgent sessions on the back-wall status screen — with zero external `.glb` assets.
- **Auto / Day / Evening lighting & responsive layout:** Smoothly adapts to local time of day or manual toggle, persisted in `localStorage`, and collapses cleanly into a bottom-sheet Inspector and `Settings ▾` menu on narrow windows and phones.
- **Agent Inspector & keyboard menu:** Resizable right-side drawer (`Overview`, filterable `Timeline` with click-to-expand details, and `Sub-Agents` jump list), **`N agents ▾`** top-bar menu to reach any agent without the 3D scene, one-click copy (`cd <workspace>`, resume CLI, session ID, PID), Markdown/JSON activity export, and per-session alert mute.
- **High-signal approval alerts & health visibility:** Pulsing amber 3D desk beacons, full redacted approval command + where-to-answer banner, opt-in chime/browser notifications (`1.5s` dwell), tab-title badge, watcher source health notices, and automatic lost-hub detection (`10s` WS heartbeat).
- **Launch & control agents:** With `deskloft hub --control`, start agents in tmux from the loft, and type, approve and stop them in a real terminal in the Inspector. [Here is how](docs/setup-guide.md#launch-your-first-agent).
- **Zero-setup local watchers & strict redaction:** Automatically tails Codex, Antigravity, `jas`, and Pi logs (plus Claude Code session files for recovery/task names) read-only, summarizes shell commands without arguments, and scrubs secrets and home paths before state ingestion.

## Supported Agents

| Agent | Integration | Approval Detection | Setup |
| :--- | :--- | :--- | :--- |
| **Claude Code** | Lifecycle & tool hooks (`deskloft hook`), plus session files to recover after a restart | Native (`PermissionRequest`) | One-time `deskloft install-hooks --write` |
| **Codex CLI** | Read-only `~/.codex/sessions` watcher | Escalated sandbox calls (`3s`) + `request_user_input` | Zero setup |
| **Google Antigravity** | Read-only `~/.gemini/` transcript & summary DB watcher | Explicit agent questions (`ask_question`) | Zero setup |
| **[`jas`](https://github.com/jasonli0226/jas-agent) (`jas-agent`)** | Read-only `~/.jas/sessions` event watcher | Inferred (~`2s` when requested tool stalls) | Zero setup |
| **Pi Agent (`pi`)** | Read-only `~/.pi/agent/sessions` watcher | Activity & error states | Zero setup |
| **Custom / Any Agent** | Canonical HTTP webhook (`POST /api/v1/events`) | Explicit `approval_requested` event | Push JSON events |

## Architecture

<p align="center">
  <img src="docs/assets/architecture.svg" alt="DeskLoft System Architecture — Agents, Privacy Boundary, Rust Hub, and 3D Web Client" width="100%" />
</p>

- **Rust Hub (`src/`)**: `tokio` + `axum` single binary for Ubuntu (Linux) and macOS. Collects agent telemetry, summarizes commands, redacts sensitive strings, reduces events into canonical desk states, and broadcasts WebSocket session updates (`deskloft.v1` with `10s` heartbeats). The remote `deskloft node` command for multi-PC telemetry is planned and not implemented yet.
- **3D Web App (`web/`)**: React + TypeScript + Vite + Three.js (`@react-three/fiber`, `@react-three/drei`, `zustand`) rendering the interactive 3D office loft and Agent Inspector.

See [docs/setup-guide.md](docs/setup-guide.md) for the full setup & user manual (installation, all agent setups, UI controls, LAN/Tailscale mode, and troubleshooting), and [docs/design-spec.md](docs/design-spec.md) for the detailed architecture, protocol diagrams, and phased roadmap.

## Activity Lifecycle & State Machine

<p align="center">
  <img src="docs/assets/state-machine.svg" alt="DeskLoft Canonical Activity State Machine and 3D Loft Lifecycle" width="100%" />
</p>

Every adapter emits normalized events into 9 canonical states. Rapid tool changes pass through an `800ms` dwell window (delayed, never dropped) to prevent flicker, while `waiting_approval`, `error`, `idle`, and `offline` transition immediately.

## Quickstart

You need Rust 1.89 or newer, Node.js 20+ and `pnpm`. From a clone, one command builds the web UI and the hub, then runs it with simulated agents:

```bash
scripts/start.sh --demo
```

Open `http://127.0.0.1:4517` to watch simulated Claude Code, Codex, Antigravity, and Pi Agent workers animate across the 3D loft. Leave out `--demo` to watch your real agents. Other options go to `deskloft hub`, for example `--port 4600`.

To work on the frontend with hot reload, use the [two-terminal setup](docs/setup-guide.md#frontend-development-mode-hot-reload) instead.

## Watching Real Agents

### Claude Code

```bash
cargo install --path .
deskloft hub                      # in one terminal
deskloft install-hooks            # preview the settings change
deskloft install-hooks --write    # apply it (existing hooks are kept)
```

Do this once per machine. After an update that needs more hooks, the hub prints the command to run again, and `scripts/start.sh` offers to run it for you. Desks appear when a session starts or sends its next event. Undo with `deskloft install-hooks --remove --write`. If the hub is not running, hooks exit silently without blocking. If the hub uses a token, add `--token <token>` (or set `DESKLOFT_TOKEN`) when running `install-hooks --write`.

Hooks send only tool names, file paths, web hosts, sub-agent types, and program names such as `cargo test`. Prompts, command arguments, search patterns, and file contents are never sent. The hub also reads the names of Claude Code sessions and sub-agent tasks from `~/.claude` and shows them, redacted, on the desk labels. When a tool or turn fails, a short redacted error message is sent too, which can quote command output. Redaction only covers [known patterns](SECURITY.md), so the message can still contain other printed values, such as a bare password. The hub drops it with `--lan`, and never sends it to browsers on other machines that connect through a proxy.

### Zero-Setup Local Watchers (Antigravity, Codex, `jas`, Pi)

Nothing to set up — `deskloft hub` tails local session logs read-only and never modifies them (pass `--no-watch` to disable all automatic watchers):

- **Google Antigravity:** Reads `~/.gemini/antigravity*/brain/` transcripts and `conversation_summaries.db`. Conversations active in the last 10 minutes appear on start. Antigravity does not log command-execution permission prompts (they look like a running command), while explicit questions show as `waiting_approval`.
- **Codex CLI:** Reads `~/.codex/sessions` (or `$CODEX_HOME/sessions`). Sub-agents appear next to their parent. Escalated commands without a result after 3 seconds and `request_user_input` prompts show as `waiting_approval`.
- **[`jas`](https://github.com/jasonli0226/jas-agent) (`jas-agent`):** Reads `~/.jas/sessions` (or `$JAS_HOME/sessions`). Chats waiting for approval are detected within ~2 seconds.
- **Pi Agent (`pi`):** Reads `~/.pi/agent/sessions` (or `$PI_CODING_AGENT_DIR/sessions`). Pi does not log exits, so desks go offline 10 minutes after last activity.

## Launching & Controlling Agents

DeskLoft can start your agents too, so you do not need a window for each of them. This needs **tmux 3.2 or newer**, which is optional for everything else:

```bash
deskloft hub --control
```

<p align="center">
  <img src="docs/assets/deskloft-control.gif" alt="Launching an agent from the DeskLoft New agent dialog and interacting with its live tmux terminal in the Inspector Control tab" width="100%" />
  <br />
  <em>Local command plane (<code>deskloft hub --control</code>): click <strong>New agent</strong>, pick an agent and folder, and interact directly in the Inspector's live xterm.js <strong>Control</strong> tab.</em>
</p>

The hub prints a control token. Open `http://127.0.0.1:4517`, click **New agent**, enter the token, and choose an agent and a folder. Its terminal then opens in the loft. Agents keep running when the hub restarts.

Each launched agent usually has one desk in the loft, which also shows its activity. The [setup guide](docs/setup-guide.md#desks-of-launched-agents) lists the exceptions. Its **Control** tab in the Inspector has the real terminal, where you can type, approve and stop the agent. See [Launch Your First Agent](docs/setup-guide.md#launch-your-first-agent) for the steps, and [Launching & Controlling Agents](docs/setup-guide.md#5-launching--controlling-agents) for everything else.

## Approval Alerts & Shortcuts

Click **Alerts off** in the top bar to enable approval alerts. When an agent waits for approval for more than `1.5s`, DeskLoft plays a chime and, if the tab is unfocused, shows a browser notification that focuses that desk when clicked (you can also mute individual sessions in the Inspector). Notifications require `localhost` or HTTPS; over plain HTTP on a LAN only the chime works.

| Key | Action |
| :--- | :--- |
| `Space` | Jump to the next agent that needs approval, the longest wait first (agents that [may be gone](docs/setup-guide.md#approvals-of-agents-that-may-be-gone) last), and then to agents with an error |
| `1` – `9` | Focus primary desk #1–#9 and open the Agent Inspector |
| `[` / `]` | Step to previous / next visible agent |
| `Esc` / `0` | Close inspector and return camera to Overview |
| `H` | Hide / restore HUD overlays (approval alerts and the approvals button stay) |

## Running Tests

```bash
cargo test
cd web && pnpm test && pnpm build
```

## Security Defaults

- `deskloft hub` binds strictly to `127.0.0.1:4517` by default.
- Passing `--lan` requires a bearer token (`--token` or `DESKLOFT_TOKEN`) for event ingestion and WebSocket connections. The web page prompts for the token and sends it via the `deskloft.token.<hex>` WebSocket subprotocol — never in the URL.
- Launching agents is off by default. `--control` turns it on for the local machine only, with its own control token. It does not work with `--lan`. The hub refuses control requests from proxies that announce themselves with forwarding headers. It cannot recognize others, so do not forward or tunnel the port.
- Terminals of launched agents are not redacted. Their content goes only to viewers with the control token, never into logs or the loft's event stream.
- The redactor scrubs home paths, API keys, bearer tokens, private key headers, and `.env` assignments before events enter state or leave the host. It only finds known patterns. Check exports before you share them.

See [SECURITY.md](SECURITY.md) for the full security model and vulnerability reporting process.

## Documentation & Community

- [Setup & User Manual](docs/setup-guide.md) — installation, agent setups, LAN/Tailscale topology, UI controls, and troubleshooting
- [Design Specification & Roadmap](docs/design-spec.md) — architecture, privacy pipeline, canonical state machine, inspector spec, and phased roadmap
- [Contributing Guide](CONTRIBUTING.md) — development setup, testing requirements, PR workflow, and adding new agent adapters
- [Security Policy](SECURITY.md) — privacy boundaries, network defaults, and responsible disclosure

## License

Released under the [MIT License](LICENSE).
