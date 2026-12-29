# DeskLoft — Design Specification

## 1. Vision & Scope

**DeskLoft** (`deskloft`) is a local-first, LAN-capable 3D virtual office loft where your AI coding agents (**Claude Code**, **Codex CLI**, **Google Antigravity**, **Pi Agent**, and custom harnesses) sit together at desks and work in real time.

When an agent is running on your Ubuntu or macOS machine (or another PC on your network), its avatar sits at its desk and animates based on live activity (`thinking`, `reading`, `coding`, `terminal`, `browsing`, `waiting_approval`, `error`). When idle, it steps over to the lounge; when stopped, its desk powers down. For managed sessions (PTY/`tmux`/RPC), you can also send prompts, approve tool calls, or interrupt agents directly from the web UI.

### Goals
- **At-a-glance situational awareness** across heterogeneous coding agents and multiple Ubuntu/macOS hosts on the same LAN or Tailscale network.
- **Passive observation + opt-in control:** watches unmanaged CLI sessions read-only via hooks/transcripts, and enables bi-directional input for `deskloft`-launched (PTY), `tmux`, or RPC-capable sessions.
- **High-signal interruptions:** diegetic 3D beacons and optional audio/browser alerts when an agent hits `waiting_approval`. `error` stays visual only, because routine tool failures such as a failing test also report it.
- **Single-binary deployment:** one Rust binary (`deskloft`) serves/embeds the 3D web UI and runs in either `hub` or `node` mode with minimal RAM/CPU overhead.

### Non-Goals (MVP)
- Cloud SaaS relay or multi-tenant hosting (stays strictly local / private LAN / Tailscale).
- Injecting keystrokes into arbitrary unmanaged OS terminal windows via fragile accessibility hacks.
- Photorealistic 3D assets or physics engines (procedural low-poly diorama only).

---

## 2. System Architecture (Hub + Node)

One Rust binary powers both the central **Hub** (hosting the 3D web app and aggregating state) and remote **Nodes** (running on other Ubuntu/macOS machines on your LAN). On a single PC, `deskloft hub` runs both the local collector and the web server in one process.

```mermaid
flowchart LR
    subgraph HostA["Host A (Ubuntu / macOS) — Hub + Local Node"]
        A1["Claude Code / Codex / Antigravity / Pi"]
        AD1["Local Adapters + Redactor"]
        CMD1["PTY / tmux / RPC Executor"]
        HUB["DeskLoft Hub (Axum + State Reducer)"]
        UI["3D Web UI (React + Three.js)"]
        A1 --> AD1 --> HUB
        HUB --> CMD1 --> A1
        HUB --- UI
    end

    subgraph HostB["Host B (Remote Ubuntu / macOS) — Node"]
        B1["Local Coding Agents"]
        AD2["Node Adapters + Redactor"]
        CMD2["PTY / tmux / RPC Executor"]
        B1 --> AD2
        CMD2 --> B1
    end

    subgraph Browser["Any Browser on LAN (Ubuntu / macOS)"]
        R3F["React + Three.js (R3F) 3D Loft"]
        HUD["Inspector Drawer + Command Box"]
    end

    AD2 -- "Authenticated WS (Events)" --> HUB
    HUB -- "Authenticated WS (Commands)" --> CMD2
    HUB <--> R3F
    HUB <--> HUD
```

### Technology Stack
| Layer | Choice | Rationale |
| :--- | :--- | :--- |
| **Backend Daemon (`hub` / `node`)** | **Rust** (`tokio`, `axum`, `serde`, `clap`, `notify`, `portable-pty`) | Tiny RAM footprint (~5–15 MB), strict ADT enums for state transitions, single binary for Linux and macOS, native async WebSockets and PTY handling. |
| **3D Web Frontend (`web/`)** | **React + TypeScript + Vite + Three.js (`@react-three/fiber`, `@react-three/drei`)** | Procedural low-poly 3D loft with zero external `.glb` pipeline; consistent WebGL2 rendering in Chrome/Firefox/Safari across Ubuntu and macOS; installable as a PWA. |
| **Frontend State** | **Zustand** | High-frequency WebSocket delta updates without React re-render churn; `useFrame` reads animation targets directly. |
| **Target Platforms** | **Ubuntu (Linux x86_64/arm64) & macOS (Apple Silicon / Intel)** | Built per OS locally or via GitHub Actions release matrix. |

---

## 3. Canonical Data Model & State Machine

All adapters emit normalized events into one canonical schema so the 3D client remains completely agent-agnostic.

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
To prevent visual flickering when tools fire rapidly, the reducer applies a minimum dwell window (`800ms`, bypassed immediately for `waiting_approval`, `error`, `idle` and `offline`; other states are delayed, not dropped) plus TTL decay timers (`30s` active → `idle`, or `15m` while a tool is running or the process is known to be alive; `10m` idle → `offline`). Sessions with a local PID go `offline` as soon as the process exits, and not before. Offline sessions are removed `15m` after their last event.

Claude Code sub-agents are separate sessions (`<session>:<agent>`) linked by `parentSessionId`. They often run in the background, so they keep working when the parent goes `idle` and end only when they stop or the parent goes `offline`. Finished ones are removed after `30s`.

---

## 4. Agent Adapter & Command Matrix

| Agent | Observation Signal (Read-Only) | Sub-Agents | Command Control Plane (Bi-Directional) |
| :--- | :--- | :--- | :--- |
| **Claude Code** | Hooks via `deskloft hook` (lifecycle, tool, `PermissionRequest`, sub-agent events) + incremental `~/.claude/projects/*/*.jsonl` tail | Native (`SubagentStart` + `parentUuid`) | `deskloft run claude` (PTY), `tmux send-keys`, or `claude -p --resume <id>` |
| **Codex CLI** | Incremental `~/.codex/sessions/**/rollout-*.jsonl` tail + `notify` hook + process check | Rollout event metadata | `deskloft run codex` (PTY), `tmux send-keys`, or `codex exec` |
| **Google Antigravity** | Incremental `~/.gemini/antigravity/brain/*/.system_generated/logs/transcript.jsonl` tail + read-only `conversation_summaries.db`. Hooks are avoided: a `PreToolUse` hook that states no decision allows the tool | `parent_conversation_id` in the summary database | Antigravity local conversations HTTP API / `agy` CLI |
| **Pi Agent (`pi`)** | Pi TypeScript extension hooks (`agent_start`, `tool_execution_start/end`, `agent_end`) + `~/.pi/agent/sessions/*/*.jsonl` tail | Sub-process / extension correlation | `deskloft run pi` (PTY), `tmux`, or Pi RPC/extension socket |
| **Generic / Custom** (`jas-agent`, OpenCode, etc.) | `POST /api/v1/events` webhook or configured JSONL glob + process watcher | Optional `parentSessionId` | `deskloft run <cmd>` (PTY) or `tmux` target |

---

## 5. Security, Privacy & Performance

- **Safe-by-default networking:** `deskloft hub` binds strictly to `127.0.0.1:4517` by default. Multi-PC LAN access requires explicit `--lan` and a required bearer token (`--token` / `DESKLOFT_TOKEN`).
- **Browser origin guard:** Requests whose `Origin` does not match `Host` are rejected. Without a token, `Host` must be loopback, which blocks DNS rebinding.
- **Strict Redaction Pipeline:** Runs inside each Node before events leave the host. Strips home directories, API keys, bearer tokens, private key headers, and `.env` assignments. Never emits raw file contents or full prompt bodies by default.
- **Resource Budgets:** Rust daemon `< 1%` CPU and `< 15 MB` RSS; 3D client targets 60 FPS active and pauses when hidden.

---

## 6. Phased Roadmap

1. **Phase 1 — Tracer Bullet MVP (Current Scaffold):**
   - Rust `deskloft` binary (`hub`, `--demo`) with canonical state reducer, redactor, Axum HTTP/WS server, and multi-agent simulator.
   - Procedural low-poly 3D React Three Fiber loft (`web/`) with animated agent desks, monitor glow shaders, camera focus, and Inspector Drawer.
   - First real adapter: **Claude Code** (hooks + JSONL tailer).
2. **Phase 2 — Multi-Agent & Multi-PC LAN:**
   - **Codex CLI**, **Google Antigravity**, **Pi Agent**, and generic webhook adapters.
   - Authenticated `deskloft node --hub <url>` remote host streaming across Ubuntu & macOS.
   - Swarm hot-desks for sub-agents + lounge walk-over for idle agents.
3. **Phase 3 — Bi-Directional Command Plane & Polish:**
   - `deskloft run <agent>` PTY wrapper + `tmux` bridge + live command/approval dispatch from the web Inspector Drawer.
   - Repo-grouped office islands, desktop PWA notifications, and GitHub Actions release binaries for Ubuntu and macOS.
