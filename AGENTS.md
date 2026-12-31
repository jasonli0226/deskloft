# AGENTS.md — DeskLoft

## Project Overview

**DeskLoft** is a Rust (`tokio` + `axum`) + React Three Fiber (`web/`) application that visualizes running local and LAN AI coding agents (`claude-code`, `codex`, `antigravity`, `pi-agent`, `jas`, `custom`) inside a procedural low-poly 3D office loft.

## Repository Layout

- `src/main.rs` — CLI (`clap`) for `hub` and `node` modes.
- `src/model.rs` — Canonical `AgentKind`, `ControlMode`, `ActivityState`, `AgentSession`, `AgentEvent`, and WebSocket frame types.
- `src/hub.rs` — Hub options, startup, background tasks and shutdown.
- `src/logging.rs` — Log setup; silences the libraries that log WebSocket content.
- `src/redact.rs` — Secret and path redaction pipeline applied before state ingestion.
- `src/origin.rs` — Host/Origin guard applied to every HTTP and WebSocket request.
- `src/auth.rs` — Constant-time token checks, shared by the telemetry and control routes.
- `src/control.rs` — Control API (`/api/v1/control`, `/api/v1/terminals`) behind `--control`: loopback only, with its own token.
- `src/control_socket.rs` — `/ws/terminals/{id}`: connects one browser terminal to a launched agent; `viewers.rs` limits and closes the sockets.
- `src/terminal/` — Launched agents: `launch.rs` (programs and folders), `tmux.rs` (the private tmux server), `bindings.rs` (what the mouse and keys may do in tmux), `environment.rs` (what agents do not inherit), `attach.rs` (one PTY with `tmux attach` per viewer), `mod.rs` (registry).
- `src/framing.rs` — Headers on every response that keep other pages from framing the loft.
- `src/calls.rs` — Open tool calls of a session, so that a parallel call does not end a wait for approval.
- `src/classify.rs` — Tool name to activity state classification by whole words.
- `src/state.rs` — State store, debounce/TTL rules, and broadcast channel.
- `src/test_stub.rs` — Creates the fake programs that tests run, from a separate process (avoids "Text file busy"). Test code only.
- `src/unconfirmed.rs` — Marks old approvals of agents that may be gone, because the hub has no process to check.
- `src/desk.rs` — Desks of launched agents: they follow their terminal instead of the TTL rules. `desk/matching.rs` finds the terminal of a session that reports activity, `desk/pending.rs` covers launches in progress, and `desk/stopped.rs` keeps removed desks away.
- `src/listener.rs` — TCP listener of the hub; sends small writes at once, so typing feels direct.
- `src/claude.rs` — Claude Code adapter: hook payload to canonical event mapping with allowlisted targets.
- `src/claude_sessions.rs` — Claude Code session files (`~/.claude/sessions`): finds sessions and prompts that the hooks missed. `claude_sessions/correct.rs` decides when a file corrects a desk, and `claude_sessions/names.rs` names the task of each session and sub-agent.
- `src/antigravity/` — Antigravity adapter: read-only transcript watcher, step translation, and summary database lookup.
- `src/codex/` — Codex adapter: read-only rollout log watcher; infers approval prompts from escalated calls without a result.
- `src/jas/` — jas adapter: read-only event log watcher; infers approval prompts from requested tools that do not start.
- `src/pi/` — Pi adapter: read-only session log watcher.
- `src/follow.rs` — Follows one session log: backfill, heartbeats and session details. Shared by the Codex, jas and Pi adapters.
- `src/watch.rs` — Polling loop shared by transcript adapters.
- `src/sources.rs` — Which watchers still work, and the time of the last Claude Code hook; reported by `/api/v1/health` and shown in the loft.
- `src/tail.rs` — Incremental JSONL reader shared by transcript adapters.
- `src/git.rs` — Repository root and branch lookup without spawning `git`.
- `src/command_summary.rs` — Reduces shell commands to program + subcommand summaries across chained segments (skipping leading flags like `git -C <dir>`); arguments never enter `target`.
- `src/hook.rs` — `deskloft hook`: forwards one payload to the local hub; must stay fast, silent and non-blocking.
- `src/hook_check.rs` — Startup notice about missing or outdated Claude Code hooks, and `install-hooks --ask`.
- `src/hook_token.rs` — Hub token stored per port for `deskloft hook`, in a file only the user can read.
- `src/launch_key.rs` — Key in the environment of a launched Claude Code agent, which proves the events of its hooks.
- `src/install.rs` — `deskloft install-hooks`: edits Claude Code settings (dry run by default).
- `src/process.rs` — `ps`-based liveness and Claude ancestor PID lookup.
- `src/demo.rs` — Synthetic multi-agent simulator (`--demo`).
- `src/server.rs` — Axum HTTP API (`/api/v1/health`, `/api/v1/state`, `/api/v1/events`, `DELETE /api/v1/sessions/{id}`) and `/ws` broadcaster with localhost/token/Origin checks.
- `scripts/start.sh` — Builds from source and runs the hub; tested with stub tools in `tests/start_script.rs`.
- `web/` — React + TypeScript + Vite + Three.js (`@react-three/fiber`, `@react-three/drei`, `zustand`) 3D loft client.
- `web/src/EmptyState.tsx` — Card shown while the loft has no visible agents.
- `web/src/AgentMenu.tsx` — List of agents in the top bar: the way to every agent without the 3D scene. Rows come from `agentRows.ts`.
- `web/src/reducedMotion.ts` — Whether the system asks for less motion; new animations must respect it.
- `web/src/alerts/` — Opt-in chime and browser notifications for `waiting_approval`; the tracker is tested in `web/tests/`.
- `web/src/control/` — Launched agents in the browser: control API and token, terminal links and selection, the New agent dialog, and the Inspector's Control tab with xterm.js in its own chunk. Never log or store terminal data here.
- `.agents/skills/jas-pr-review/` — Skill and script for the `jas` review of each pull request.
- `web/src/silenceWatch.ts` — Timer that reports a hub connection without any message, also after sleep and in throttled tabs.
- `web/src/auth.ts` — Hub token in the browser: session storage and the WebSocket subprotocol, never a URL.
- `docs/design-spec.md` — System design spec and roadmap.
- `docs/setup-guide.md` — User setup manual, per-agent configuration, UI controls, and troubleshooting.

## Development Setup & Verification

- **Prerequisites:** Rust (stable `cargo`), Node.js 20+, and `pnpm`.
- **Install dependencies (once per worktree when editing `web/`):** `cd web && pnpm install`
- **Verify Rust changes:** `cargo test`
- **Verify frontend changes:** `cd web && pnpm test && pnpm build` (runs both `web/tests/*.test.ts` and `web/src/**/*.test.ts`, type-checks, and builds `web/dist`).
- **Run locally (single process):** `cargo run -- hub` (or `--demo` for simulated agents) serves `./web/dist` at `http://127.0.0.1:4517`.
- **Run locally (frontend hot reload):** `cargo run -- hub` in one terminal and `cd web && pnpm dev` in another (`http://127.0.0.1:5173`, proxying `/api` and `/ws` to `:4517`).
- **Shared ports:** Do not kill or collide with user-started DeskLoft servers already running on `:4517` or `:5173`. Use `--port <other>` when running an isolated test hub.
- **Keep docs in sync:** Update `docs/setup-guide.md`, `README.md`, and `docs/design-spec.md` in the same PR when adding adapters, CLI flags, or user-visible behavior.

## Multi-Agent Workflow (Worktrees, Issues & PRs)

Multiple coding agents (Claude Code, Antigravity, Codex, `jas`, etc.) work on this repository in parallel. Follow these coordination rules strictly:

1. **Git Worktrees & Feature Branches:**
   - Never commit directly to `main` and never edit inside another agent's worktree.
   - Always start each task in a dedicated sibling worktree branched from the latest `origin/main`:
     ```bash
     git fetch origin main
     git worktree add ../deskloft-<short-topic> -b feat/<short-topic> origin/main
     ```
   - After the PR merges, remove the worktree (`git worktree remove ../deskloft-<short-topic>`), then delete the branch locally (`git branch -D <branch>`) and on GitHub (`git push origin --delete <branch>`).
2. **GitHub Issue Intake & Claiming:**
   - Track all planned features, adapters, bugs, and follow-up work as **GitHub Issues** (`jasonli0226/deskloft`).
   - Before picking up a task, inspect open issues (`gh issue list`), open PRs (`gh pr list`), and active worktrees (`git worktree list`) to avoid duplicate work or overlapping edits.
   - When starting an issue, **comment on the GitHub issue** stating which agent is handling it and on what branch (for example: `Claiming #1 — handled by Antigravity on branch feat/inspector-v1.`). Post a brief follow-up comment if blocked, handing off, or splitting scope.
   - If you discover new follow-up work or non-blocking polish items, file a GitHub issue rather than silently expanding PR scope.
3. **Pull Requests & Integration:**
   - Open a small, single-concern PR referencing its issue (`Closes #<n>` in the PR body).
   - After opening a PR, and again after pushing code changes to it, get a `jas` review verdict by following `.agents/skills/jas-pr-review/SKILL.md`. Fix a `FAIL` before merging; file real findings of a `PASS_WITH_ISSUES` as labeled GitHub issues. On `PASS`, and on `PASS_WITH_ISSUES` once the issues are filed, squash merge without asking, unless an exception in the skill applies. A docs-only PR (only `README.md` and `docs/`) skips the review and is squash merged directly. If the review cannot run because `jas`, `jq` or `gh` is not installed, there is no verdict: do not retry, do not review the PR yourself instead, and do not merge. Tell the user which command is missing (`jas` is [jas-agent](https://github.com/jasonli0226/jas-agent)).
   - Rebase onto `origin/main` and re-run `cargo test` and/or `cd web && pnpm test && pnpm build` before marking ready or merging.
   - Respect cross-agent boundaries when working in parallel (e.g., separate `src/` vs `web/` tracks when possible, keep `<AlertToggle />` mounted when hiding HUD, and keep `web/package.json` `"test"` running both `tests/*.test.ts` and `src/**/*.test.ts`).

## Engineering Rules

- Keep files focused (<400 lines typical) and functions small (<50 lines).
- Prefer TDD (failing test first) for reducers, redactors, adapters, and protocol parsers.
- Never emit raw file contents, full prompts, or unredacted secrets over HTTP/WebSockets or in logs. The only exception: terminal bytes of launched agents are unredacted. They travel only over `/ws/terminals/{id}`, never into logs, events or `/ws`.
- Keep `127.0.0.1` as the default bind address; require explicit `--lan` + bearer token before accepting non-loopback traffic.
- Verify Rust changes with `cargo test` and frontend changes with `cd web && pnpm test && pnpm build`.
