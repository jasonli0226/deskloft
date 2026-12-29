# AGENTS.md — DeskLoft

## Project Overview

**DeskLoft** is a Rust (`tokio` + `axum`) + React Three Fiber (`web/`) application that visualizes running local and LAN AI coding agents (`claude-code`, `codex`, `antigravity`, `pi-agent`, `custom`) inside a procedural low-poly 3D office loft.

## Repository Layout

- `src/main.rs` — CLI (`clap`) for `hub` and `node` modes.
- `src/model.rs` — Canonical `AgentKind`, `ControlMode`, `ActivityState`, `AgentSession`, `AgentEvent`, and WebSocket frame types.
- `src/redact.rs` — Secret and path redaction pipeline applied before state ingestion.
- `src/origin.rs` — Host/Origin guard applied to every HTTP and WebSocket request.
- `src/state.rs` — State store, tool-to-activity classification, debounce/TTL rules, and broadcast channel.
- `src/claude.rs` — Claude Code adapter: hook payload to canonical event mapping with allowlisted targets.
- `src/antigravity/` — Antigravity adapter: read-only transcript watcher, step translation, and summary database lookup.
- `src/jas/` — jas adapter: read-only event log watcher; infers approval prompts from requested tools that do not start.
- `src/pi/` — Pi adapter: read-only session log watcher.
- `src/follow.rs` — Follows one session log: backfill, heartbeats and session details. Shared by the jas and Pi adapters.
- `src/watch.rs` — Polling loop shared by transcript adapters.
- `src/tail.rs` — Incremental JSONL reader shared by transcript adapters.
- `src/git.rs` — Repository root and branch lookup without spawning `git`.
- `src/command_summary.rs` — Reduces shell commands to program + subcommand; arguments never leave the hook.
- `src/hook.rs` — `deskloft hook`: forwards one payload to the local hub; must stay fast, silent and non-blocking.
- `src/install.rs` — `deskloft install-hooks`: edits Claude Code settings (dry run by default).
- `src/process.rs` — `ps`-based liveness and Claude ancestor PID lookup.
- `src/demo.rs` — Synthetic multi-agent simulator (`--demo`).
- `src/server.rs` — Axum HTTP API (`/api/v1/health`, `/api/v1/state`, `/api/v1/events`) and `/ws` broadcaster with localhost/token/Origin checks.
- `web/` — React + TypeScript + Vite + Three.js (`@react-three/fiber`, `@react-three/drei`, `zustand`) 3D loft client.
- `web/src/alerts/` — Opt-in chime and browser notifications for `waiting_approval`; the tracker is tested in `web/tests/`.
- `docs/design-spec.md` — System design spec and roadmap.

## Engineering Rules

- Keep files focused (<400 lines typical) and functions small (<50 lines).
- Prefer TDD (failing test first) for reducers, redactors, adapters, and protocol parsers.
- Never emit raw file contents, full prompts, or unredacted secrets over HTTP/WebSockets or in logs.
- Keep `127.0.0.1` as the default bind address; require explicit `--lan` + bearer token before accepting non-loopback traffic.
- Verify Rust changes with `cargo test` and frontend changes with `cd web && pnpm test && pnpm build`.
