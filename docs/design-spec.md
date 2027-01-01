# DeskLoft — Design Specification

## 1. Vision & Scope

**DeskLoft** (`deskloft`) is a local-first, LAN-capable 3D virtual office loft where your AI coding agents (**Claude Code**, **Codex CLI**, **Google Antigravity**, **`jas`**, **Pi Agent**, and custom harnesses) sit together at desks and work in real time.

When an agent is running on your Ubuntu or macOS machine (or another PC on your network), its avatar sits at its desk and animates based on live activity (`thinking`, `reading`, `coding`, `terminal`, `browsing`, `waiting_approval`, `error`). When idle, it steps over to the lounge and cycles through expressive idle activities (napping with a snoring bubble and `Zzz`s, scrolling a glowing phone, sipping coffee, vibing with headphones, or stretching — pinnable from the Inspector's **Lounge Activity** picker); when stopped, its desk powers down. For managed sessions (PTY/`tmux`/RPC), you can also send prompts, approve tool calls, or interrupt agents directly from the web UI.

### Goals
- **At-a-glance situational awareness** across heterogeneous coding agents and multiple Ubuntu/macOS hosts on the same LAN or Tailscale network.
- **Passive observation + opt-in control:** watches unmanaged CLI sessions read-only via hooks/transcripts, and enables bi-directional input for `deskloft`-launched (PTY), `tmux`, or RPC-capable sessions.
- **High-signal interruptions:** diegetic 3D beacons and optional audio/browser alerts when an agent hits `waiting_approval`. `error` stays visual only, because routine tool failures such as a failing test also report it.
- **Single-binary deployment:** one Rust binary (`deskloft`) serves the 3D web UI and runs `deskloft hub` with minimal RAM/CPU overhead (a companion `deskloft node` remote-collector mode is planned in `#8`; running `deskloft node` currently prints a notice and exits `0`).

### Non-Goals (MVP)
- Cloud SaaS relay or multi-tenant hosting (stays strictly local / private LAN / Tailscale).
- Injecting keystrokes into arbitrary unmanaged OS terminal windows via fragile accessibility hacks.
- Photorealistic 3D assets or physics engines (procedural low-poly diorama only).

---

## 2. System Architecture (Hub + Planned Node)

On a single PC, `deskloft hub` runs both the local adapters/watchers and the web server in one Rust binary. Remote multi-PC collection via `deskloft node` is planned (`#8`) and not yet implemented (`deskloft node` currently prints a warning and exits `0`).

![DeskLoft System Architecture](assets/architecture.svg)

### Multi-Host Topology (Hub + Local Control + Remote Node)

```mermaid
flowchart LR
    subgraph HostA["Host A (Ubuntu / macOS) — Hub + Local Node"]
        A1["Claude Code / Codex / Antigravity / jas / Pi"]
        AD1["Local Adapters + Redactor"]
        CMD1["Private tmux Server (--control, loopback only)"]
        HUB["DeskLoft Hub (Axum + State & Desk Reducer)"]
        UI["3D Web UI (React + Three.js + xterm.js)"]
        A1 --> AD1 --> HUB
        HUB <--> CMD1
        CMD1 <--> A1
        HUB --- UI
    end

    subgraph HostB["Host B (Remote Ubuntu / macOS) — Node (Phase 2)"]
        B1["Local Coding Agents"]
        AD2["Node Adapters + Redactor"]
        CMD2["PTY / tmux / RPC Executor (Phase 3)"]
        B1 --> AD2
        CMD2 -.-> B1
    end

    subgraph Browser["Browser (Localhost or LAN / Tailscale)"]
        R3F["React + Three.js (R3F) 3D Loft"]
        HUD["Inspector Drawer + Alerts (+ Control Tab on 127.0.0.1)"]
    end

    AD2 -- "Authenticated HTTP/WS (Events)" --> HUB
    HUB -. "Authenticated WS (Commands)" .-> CMD2
    HUB <--> R3F
    HUB <--> HUD
```

### Event Ingestion & Privacy Pipeline

HTTP webhook and hook requests pass through the Origin, auth, framing, and size guard first before command summarization and secret/path redaction; read-only local log watchers run in-process through the same summarizer and redaction pipeline. On loopback, the redacted full command is kept in `detail` (and failure output in `errorMessage`) while `target` stays summarized to the command verb; both sensitive fields are dropped with `--lan` and omitted on proxied or non-loopback requests. When `--control` is enabled on loopback, live terminal bytes travel on a separate unredacted WebSocket (`/ws/terminals/{id}`) gated by its own control token and never enter logs or `/ws`:

```mermaid
sequenceDiagram
    autonumber
    participant Agent as Coding Agent / Log File
    participant Guard as Origin, Auth & Framing Guard
    participant Adapter as Adapter + Command Summary
    participant Redact as Redactor (src/redact.rs)
    participant Store as LabStore + Calls & Desk Reducer
    participant Client as 3D Loft Web Client (/ws)

    Agent->>Guard: HTTP POST /api/v1/events (or in-process read-only log poll)
    Guard->>Guard: Verify Host/Origin, Bearer/DESKLOFT_LAUNCH_KEY, framing & ≤ 256 KiB (HTTP)
    Guard->>Adapter: Validated event / parsed log line
    Adapter->>Redact: Summarize target to cmd verb; keep full cmd as detail (loopback-only)
    Redact->>Store: Scrub ~ paths, API keys, tokens, PEM headers, .env values (drop detail/errorMsg if --lan)
    Store->>Store: Apply 800ms dwell, open-call tracking, 15m unconfirmed mark, desk match, 150-entry log
    Store-->>Client: Broadcast full session snapshot/upsert (+ 10s heartbeat; strip detail/errorMsg on proxy)
    Client->>Client: Update Zustand store, 3D loft/Wall Screen, Inspector, SourceStatus & Alerts
```

**Heartbeat:** The hub sends `{"kind":"heartbeat"}` on `/ws` right after the snapshot and then every 10 seconds. It is a normal message, because page JavaScript cannot see WebSocket pings. Any message counts as a sign of life. After 30 seconds without one, the page abandons the socket, shows the notice for a lost hub and reconnects. The page expects this only from a hub that has sent a heartbeat on the same connection, so it stays connected to older hubs. Older pages ignore the message.

### Technology Stack
| Layer | Choice | Rationale |
| :--- | :--- | :--- |
| **Backend Daemon (`hub` / planned `node`)** | **Rust** (`tokio`, `axum`, `serde`, `clap`, `rusqlite`, `portable-pty`) | Tiny RAM footprint (~5–15 MB), strict ADT enums for state transitions, single binary for Linux and macOS, polling read-only log watchers, native async WebSockets, and PTY/tmux attachment. |
| **3D Web Frontend (`web/`)** | **React + TypeScript + Vite + Three.js (`@react-three/fiber`, `@react-three/drei`)** | Procedural low-poly 3D loft with zero external `.glb` pipeline; consistent WebGL2 rendering in Chrome/Firefox/Safari across Ubuntu and macOS. |
| **Frontend State** | **Zustand** | Central store receiving full `session_upsert` / `session_removed` WebSocket updates; Three.js `useFrame` animation loops read live refs directly without triggering per-frame React re-renders. |
| **Target Platforms** | **Ubuntu (Linux x86_64/arm64) & macOS (Apple Silicon / Intel)** | Built per OS locally or via GitHub Actions release matrix. |

---

## 3. Canonical Data Model & State Machine

All adapters emit normalized events into one canonical schema so the 3D client remains completely agent-agnostic.

![DeskLoft Canonical Activity State Machine](assets/state-machine.svg)

```mermaid
stateDiagram-v2
    [*] --> offline
    offline --> idle : session_start
    idle --> Active : tool_start / activity
    Active --> idle : 30s quiet (15m w/ running tool or live PID)
    idle --> offline : 10m decay / PID exit / session_end
    Active --> offline : PID exit / session_end

    state Active {
        [*] --> thinking
        thinking --> reading : Read / grep / glob
        reading --> coding : Write / edit / patch
        coding --> terminal : Shell / build / test
        terminal --> browsing : Web / browser tool
        browsing --> thinking : Next reasoning turn
    }

    Active --> waiting_approval : approval_requested (immediate bypass)
    Active --> error : tool error (immediate bypass)
    waiting_approval --> waiting_approval : 15m silent & no PID check → approval.unconfirmed
    waiting_approval --> Active : last open approval resolved
    error --> Active : retry / next tool
    waiting_approval --> offline : PID exit / session_end
    error --> offline : PID exit / session_end
```

### Activity States
- `offline` — No running session
- `idle` — Session alive, no activity beyond idle timeout (30s)
- `thinking` — Model reasoning / generating
- `reading` — File read, grep, glob, search
- `coding` — File write, edit, patch
- `terminal` — Shell command, build, test
- `browsing` — Web search, fetch, browser automation
- `waiting_approval` — Blocked on user permission / question
- `error` — Tool failure, crash, or unhandled error

### Debouncing & Decay
To prevent visual flickering when tools fire rapidly, the reducer applies a minimum dwell window (`800ms`, bypassed immediately for `waiting_approval`, `error`, `idle` and `offline`; other states are delayed, not dropped) plus TTL decay timers (`30s` active → `idle`, or `15m` while a tool is running or the process is known to be alive; `10m` idle → `offline`). When an agent identifies its tool calls (Claude Code hooks, Codex logs, or `toolCallId` in a custom event), `waiting_approval` ends only when the waiting call ends, all calls of the batch are done, or the turn ends. Parallel calls do not end it. Without call IDs, the next tool event ends it. Sessions with a local PID go `offline` as soon as the process exits, and not before. `waiting_approval` has no time limit, because the approval can be real. After `15m` without an event, and if the hub cannot check that the agent runs, the session gets `approval.unconfirmed`. The next event removes it. Offline sessions are removed `15m` after their last event. For events over HTTP, these rules use the time at which the hub received them, because the clock of the client can be wrong. The `timestamp` of the event is only for display.

Claude Code sub-agents are separate sessions (`<session>:<agent>`) linked by `parentSessionId`. They often run in the background, so they keep working when the parent goes `idle` and end only when they stop or the parent goes `offline`. Finished ones are removed after `30s`.

The optional `taskName` of a session says what the agent works on. The hub takes it from the files of Claude Code (`src/claude_sessions/names.rs`), redacts it, and never accepts it from an event. Labels show agent, project and task, so that agents in the same project can be told apart.

---

## 4. Agent Adapter & Command Matrix

| Agent | Observation Signal (Read-Only) | Sub-Agents | Command Control Plane (Bi-Directional) |
| :--- | :--- | :--- | :--- |
| **Claude Code** | Hooks via `deskloft hook` (lifecycle, tool, `PermissionRequest`, sub-agent events) + `~/.claude/sessions/*.json`, where Claude Code keeps the status, PID and folder of each running session. The hub polls these files to find sessions and prompts that the hooks missed, for example while it was stopped. Hooks come first: a file corrects a desk only if they still differ 3 seconds after the status changed. Transcripts are not read, because they cannot tell a pending approval from a read-only command that is still running | Native (`SubagentStart` + `parentUuid`) | Shipped: `deskloft hub --control` (private `tmux`). Planned (`#68`): `deskloft run claude` (PTY) |
| **Codex CLI** | Incremental `~/.codex/sessions/**/rollout-*.jsonl` tail (no `notify` hook needed: it only reports turn ends, which the logs cover). Prompts are not logged, so approval is inferred from escalated calls without a result | `parent_thread_id` in the first log line | Shipped: `deskloft hub --control` (private `tmux`). Planned (`#68`): `deskloft run codex` (PTY) |
| **Google Antigravity** | Incremental `~/.gemini/antigravity/brain/*/.system_generated/logs/transcript.jsonl` tail + read-only `conversation_summaries.db`. Hooks are avoided: a `PreToolUse` hook that states no decision allows the tool | `parent_conversation_id` in the summary database | Shipped: `deskloft hub --control` (`agy` in private `tmux`). Planned: Antigravity local conversations API |
| **Pi Agent (`pi`)** | Incremental `~/.pi/agent/sessions/*/*.jsonl` tail (no extension needed: the logs cover tool starts, results, errors, and turn ends) | Sub-process / extension correlation | Shipped: `deskloft hub --control` (private `tmux`). Planned (`#68`): `deskloft run pi` (PTY) / RPC |
| **`jas` (`jas-agent`)** | Incremental `~/.jas/sessions` event log tail; infers `waiting_approval` when a requested tool does not start | Optional `parentSessionId` | Shipped: `deskloft hub --control` (private `tmux`). Planned (`#68`): `deskloft run jas` (PTY) |
| **Generic / Custom** (OpenCode, custom scripts, etc.) | `POST /api/v1/events` webhook (configured JSONL glob planned) | Optional `parentSessionId` | Planned (`#68`): `deskloft run <cmd>` (PTY) |

---

## 5. Agent Inspector Panel

Clicking any agent desk, sub-agent pod, or pressing `1–9` / `Space` opens the right-side **Agent Inspector Panel** alongside the interactive 3D loft.

### Layout & Navigation
- **Responsive width & resize:** Default `480px` (clamped `min(520px, 46vw)`), draggable left-edge resize (`380px–780px`), and a `Compact / Wide` toggle so long paths, commands, and logs do not truncate.
- **Agent stepping:** Header `‹` / `›` controls (and `[` / `]` hotkeys) step across active agents without returning to the 3D scene; `Esc` / `0` resets to overview.
- **Narrow windows:** Below 900 px the panel is a bottom sheet over 60% of the height, and the scene shrinks to the space above it. The limit is in `narrowScreen.ts` and `index.css`.
- **Keyboard and focus:** The focus moves to the title on opening and returns on closing. Arrow keys move through the tabs without opening them, because **Control** connects to a terminal. The resize handle takes arrow keys.
- **Tabbed body:**
  - **Overview:** Live focus banner, session metadata, activity breakdown, recent files/commands, and parent/child links.
  - **Timeline:** Full-width, filterable activity log with wrapped targets, step duration deltas, and relative + exact timestamps.
  - **Sub-Agents:** Shown with a live count badge whenever a session has children or siblings; displays each sub-agent's state, active tool/target, elapsed time, and one-click jump.
  - **Control:** Only for agents launched by DeskLoft (sessions with a `terminalId`). A full interactive terminal for prompts, approvals, and interrupts, with Expand, Copy attach command, and Stop agent.

### Information Architecture
- **Header:** Agent kind badge (`Claude Code`, `Codex CLI`, `Antigravity`, `Pi Agent`, `Custom`), display name, live status pill, session uptime (`startedAt`), live-ticking last activity (`lastEventAt`), prev/next arrows, expand, and close.
- **Live Focus Banner:** Prominent callout showing `activeTool` + full wrapped `activeTarget`. Highlights in amber on `waiting_approval` and red on `error` so the user immediately sees why attention is required. For an approval it shows the description, the full redacted command (loopback-only), the waiting time and where to answer, from the `approval` field of the session. In `error` it also shows the redacted error message.
- **Environment & Runtime:** Full wrapped `workspacePath`, `gitBranch`, `hostId`, `pid`, copyable short `sessionId`, and `controlMode`.
- **Activity Summary:** Tool calls, error count and error rate, active sub-agents, a proportional state-breakdown bar (`Reading / Coding / Terminal / Browsing / Thinking`), and a deduplicated **Recent Files & Commands** list derived from redacted activity events. Clicking any target row expands all recent calls touching that target with tool, status, description, and timestamp.
- **Improved Timeline:** Filter pills (`All`, `Coding`, `Terminal`, `Reading`, `Errors`, `Approvals`), elapsed duration between steps, collapsible consecutive duplicate states, and clickable rows that expand full item details (error message with Copy, agent description, wrapped redacted command/target detail with Copy, exact timestamp, duration, and exit code).

### Actions & Controls
- **Immediate (Web-only):**
  - Quick copy buttons for `cd <workspacePath>`, CLI resume command (`claude --resume <id>`, `codex resume <id>`), `sessionId`, and `pid`.
  - Camera focus / re-center and parent/child jump navigation.
  - Per-session local alert mute/snooze (overrides global approval chime/notification for a single agent).
  - Export recent activity log (copy Markdown summary or download JSON).
- **Hub-Enriched (Phase 2):**
  - Rich safe activity metadata: redacted agent-authored `description` (`Bash`/`Agent` description, `run_command` `toolSummary`, `invoke_subagent` role, `Read` line range), loopback-only redacted command `detail` (automatically stripped by the hub when `--lan` is enabled), per-tool `durationMs`, `exitCode`, and improved multi-segment command summarization (handling `git -C <dir>` flags and chained `&&` segments).
  - Failure reasons: a redacted `errorMessage` (at most 400 characters, keeping the start and the end) on `error` events from the Claude Code, Antigravity, Codex, `jas`, and Pi adapters. It can quote command output, so it is loopback-only like `detail`.
  - Deeper activity ring buffer (`150` entries, up from `30`).
  - Manual desk dismissal via `DELETE /api/v1/sessions/:id` so stuck or finished desks can be cleared immediately. Desks of launched agents answer `409`; they follow their terminal and go when it is removed.
  - Optional telemetry fields when adapters expose them: `model`, context window utilization (`%`), estimated cost, and structured `approvalDetail`.
- **Bi-Directional Control (Phase 3, managed sessions only):**
  - **New agent** button that launches an agent in a project folder, inside a tmux session owned by the hub. Only for hubs with `--control`; otherwise the dialog explains how to turn it on.
  - Full interactive terminal in the Control tab for prompts, approvals and interrupts. Read-only desks have no Control tab.
  - Optional loopback-only local launcher action (open workspace in editor or focus terminal window).

---

## 6. Security, Privacy & Performance

- **Safe-by-default networking:** `deskloft hub` binds strictly to `127.0.0.1:4517` by default. Multi-PC LAN access requires explicit `--lan` and a required bearer token (`--token` / `DESKLOFT_TOKEN`).
- **Browser origin guard:** Requests whose `Origin` does not match the served scheme and `Host` are rejected. The scheme is `http`, or `X-Forwarded-Proto` behind a TLS proxy. Without a token, `Host` must be loopback, which blocks DNS rebinding.
- **Token handling in the browser:** The web client keeps the token in session storage and sends it as a WebSocket subprotocol (`deskloft.token.<hex>`), next to `deskloft.v1`, which the hub selects. The hub does not accept tokens in URLs.
- **Token handling in hooks:** `install-hooks --token` stores the token per port in `~/.config/deskloft/` with mode `0600`. `deskloft hook` reads it unless `DESKLOFT_TOKEN` is set. The token is never written to Claude Code's settings.
- **Proof for launched Claude Code agents:** Each launch puts a random key into the environment of the agent (`DESKLOFT_LAUNCH_KEY`). `deskloft hook` sends it as a header. tmux and the hub keep only its SHA-256. While the agent runs, only events with the key can link to its desk, or change its session and sub-agents.
- **Events for other launched agents:** The hub follows launched Codex, `jas`, Antigravity and Pi agents through their own logs. While such an agent runs, the hub ignores HTTP events about its desk, session and sub-agents.
- **Bounded ingestion:** Event bodies are limited to 256 KiB, live sessions to 500, and redelivered event IDs are ignored. `/api/v1/health` reports the session count, the sources and the last hook only to authorized callers.
- **Visible sources:** A watcher that panics goes on after 5 seconds with the same position in its logs. `/api/v1/health` lists each source with `ok` and `last_poll_at`, and `last_hook_at` for Claude Code hooks. Its `status` is `degraded` while a source has failed or was silent for 15 seconds. The web client shows failed sources in the top bar and the empty state.
- **Strict Redaction Pipeline:** Runs inside each Node before events leave the host. Strips home directories, API keys, bearer tokens, private key headers, and `.env` assignments. Never emits raw file contents or full prompt bodies by default. Error messages are the one place where command output can appear; they are redacted, cut to 400 characters, and dropped with `--lan`. Without `--lan`, error messages and command previews are still left out of every response to a request that is forwarded or whose `Host` is not loopback.
- **Resource Budgets:** Rust daemon `< 1%` CPU and `< 15 MB` RSS; 3D client targets 60 FPS active and pauses when hidden.

---

## 7. Phased Roadmap

1. **Phase 1 — Tracer Bullet MVP (Completed):**
   - Rust `deskloft` binary (`hub`, `--demo`) with canonical state reducer, dwell debouncing, PID liveness sweep, redactor, origin guard, and Axum HTTP/WS server.
   - Procedural 3D chibi office loft (`web/`) with Day/Evening/Auto lighting, lounge walk-over for idle agents, sub-agent hot-desk pods, smooth camera rig, HUD shortcuts, offline desk toggle, and approval chime/browser notifications.
   - First real adapters: **Claude Code** (`deskloft hook`, `deskloft install-hooks`, native sub-agent child sessions) and **Google Antigravity** (`transcript.jsonl` tailer + `conversation_summaries.db` sub-agent correlation).
2. **Phase 2 — Inspector, Multi-Agent & Multi-PC LAN (In Progress):**
   - **Shipped:** **Codex CLI**, **`jas`**, and **Pi Agent** read-only adapters; Claude Code `~/.claude/sessions` recovery + task names and startup hook-health checks (`install-hooks --ask`); **Agent Inspector Panel V1** (wide resizable panel, Live Focus Banner with full redacted approval command/where-to-answer and failure `errorMessage`, Overview/Timeline/Sub-Agents tabs, `[`/`]` stepping, timeline filters, click-for-details, quick copy/export actions, manual **Dismiss**, per-session alert mute, and idle **Lounge Activity** pin/Auto picker); **hub telemetry & reliability** (redacted `description`, loopback-only `detail` & `errorMessage` stripped on `--lan` and proxied requests, `durationMs`, `exitCode`, `150`-entry history, parallel-safe open tool calls, `15m` `approval.unconfirmed` detection, watcher source health + auto-retry, `10s` WS heartbeat + `30s` lost-hub notice, `DELETE /api/v1/sessions/{id}`); articulated Pop Mart / Nendoroid chibi human 3D avatars, dynamic growing loft (up to 16 desks), readable agent/project/task desk labels with non-overlapping sub-agent labels, **`N agents ▾`** keyboard menu, narrow-window/phone responsive bottom sheet & `Settings ▾` menu, urgency-sorted back-wall status screen, expressive 3D idle lounge animations, and `prefers-reduced-motion`/screen-reader support; hardened hub API/origin/token/framing handling, secure per-port hook token storage, `DESKLOFT_LAUNCH_KEY` proof, and one-command source setup (`scripts/start.sh`).
   - **Remaining:** Optional `model`, context window utilization, and cost telemetry; configurable JSONL watcher; **Multi-PC LAN (`deskloft node`, `#8`)** with authenticated remote host streaming and host badges/filtering in the loft.
3. **Phase 3 — Bi-Directional Command Plane & Packaging (In Progress):**
   - **Shipped, for `tmux`:** `deskloft hub --control` with its own token, the **New agent** dialog that launches agents from the loft, and a browser terminal in the Inspector Control tab.
   - **Remaining:** `deskloft run <agent>` and a PTY backend without tmux.
   - **Remaining:** Repo-grouped office islands, single-binary embedded `web/dist` (`rust-embed`), and GitHub Actions release binaries for Ubuntu and macOS.
