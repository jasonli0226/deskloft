# DeskLoft

Local-first, LAN-capable 3D virtual office loft where your AI coding agents (**Claude Code**, **Codex CLI**, **Google Antigravity**, **Pi Agent**, and custom harnesses) sit together at desks and animate in real time as they work.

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

Desks appear when a session starts or sends its next event. Undo with `deskloft install-hooks --remove --write`. If the hub is not running, hooks do nothing. If the hub uses a token, export `DESKLOFT_TOKEN` in the shell that starts Claude Code.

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
