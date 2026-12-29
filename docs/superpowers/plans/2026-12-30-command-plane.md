# Command Plane Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Start a coding agent from the loft and use its full terminal in the Inspector, without opening a terminal window.

**Architecture:** The hub runs each agent in its own tmux server and polls tmux for the truth about terminals. A browser terminal is a WebSocket bridged to a `tmux attach` client in a PTY. Launch desks live in the existing `LabStore` and merge with telemetry when it arrives.

**Tech Stack:** Rust (axum, tokio, `portable-pty`), tmux, React, `@xterm/xterm`, `@xterm/addon-fit`.

**Spec:** `docs/superpowers/specs/2026-12-30-command-plane-design.md`

## Global Constraints

- Control exists only with `deskloft hub --control`. `--control --lan` exits with code 2.
- Control token: `DESKLOFT_CONTROL_TOKEN`, or generated and printed once to stdout. Never in a URL, a log line, tmux or an agent's environment. `DESKLOFT_TOKEN` stays in the environment.
- Control routes need a loopback `Host` and no `Forwarded` or `X-Forwarded-*` header, even with a valid token.
- Clients send an agent kind and a folder, never a command line. v1 has no launch flags.
- Terminal input and output never reach logs, `AgentEvent`s or `/ws`.
- tmux server: `tmux -L deskloft-<port> -f /dev/null`. Minimum tmux version: 3.2.
- Linux and macOS. Files under 400 lines, functions under 50. No agent is started through a shell string.
- Every PR passes `cargo test` and `cd web && pnpm test && pnpm build`, and updates `docs/setup-guide.md` and `README.md` for what it adds.

## Review Focus

1. The agent exits at once (bad config, not logged in): the error stays readable. Task 2.
2. A folder with spaces, `;`, `#(...)` or non-ASCII characters launches there and runs nothing else. Task 2.
3. `Ctrl+B` reaches the agent instead of acting as the tmux prefix. Task 2.
4. An exited desk stays visible although offline desks are hidden by default. Task 8.
5. Selecting a launch desk that merges with telemetry keeps the terminal open. Task 8.

## Files

| File | Responsibility |
| :--- | :--- |
| `src/terminal/launch.rs` | Agent programs, `PATH` lookup, folder validation |
| `src/terminal/tmux.rs` | The only code that runs `tmux` |
| `src/terminal/mod.rs` | `Terminals`: registry, launch, stop, refresh |
| `src/terminal/attach.rs` | PTY client for one viewer |
| `src/control.rs` | Control token, guard, HTTP routes |
| `src/control_socket.rs` | `/ws/terminals/{id}` |
| `src/desk.rs` | Launch desks and matching, as `impl LabStore` |
| `web/src/control/` | Control API client, token form, terminal, launch dialog |

---

# PR 1: Backend, control token and API

Branch `feat/command-plane-backend`. Say `Part of #9`, not `Closes`. **The user must review this PR before merge.** Install tmux first (`sudo apt install tmux`, run by the user).

### Task 1: Launch rules

**Files:** Create `src/terminal/launch.rs`, `src/terminal/mod.rs`; modify `src/main.rs` (module).

**Interfaces, produced:**

```rust
pub struct LaunchSpec { pub argv: Vec<OsString>, pub agent_session_id: Option<String> }
pub fn available_agents(path: &OsStr) -> Vec<AgentKind>;
pub fn launch_spec(kind: AgentKind, terminal_id: Uuid, path: &OsStr) -> Result<LaunchSpec, LaunchError>;
pub fn resolve_folder(input: &str, home: &Path) -> Result<PathBuf, LaunchError>;
pub enum LaunchError { UnknownAgent, FolderNotFound, NotADirectory, TooManyTerminals, TmuxMissing, TmuxFailed(String) }
```

Programs: `ClaudeCode` = `claude`, `Codex` = `codex`, `Antigravity` = `agy`, `PiAgent` = `pi`, `Jas` = `jas`. `Custom` is `UnknownAgent`. `argv[0]` is the absolute path found on `PATH`.

- [ ] **Step 1: Write failing tests** using temp directories with fake executables:
  - `lists_only_installed_agents`: `claude` and `pi` executable, `jas` present but not executable; the result is `[ClaudeCode, PiAgent]`.
  - `pi_gets_a_session_id`: argv is `[<dir>/pi, "--session-id", <terminal_id>]` and `agent_session_id == Some("pi:<terminal_id>")`.
  - `other_agents_run_without_arguments`: argv has length 1 and no session ID.
  - `custom_agents_are_refused`.
  - `resolves_home_and_links`: `~`, `~/repo` and a symlink give the canonical directory.
  - `refuses_bad_folders`: a missing path is `FolderNotFound`, a file is `NotADirectory`, and an empty or relative path is `FolderNotFound`.
- [ ] **Step 2:** `cargo test terminal::launch` fails to compile.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `cargo test terminal::launch` passes.
- [ ] **Step 5:** Commit `feat: define how agents are launched`.

### Task 2: tmux backend

**Files:** Create `src/terminal/tmux.rs`.

**Interfaces, produced:**

```rust
#[derive(Clone)] pub struct Tmux { /* socket name */ }
#[derive(Serialize, Deserialize, Clone)]
pub struct TerminalMeta { pub terminal_id: Uuid, pub agent_kind: AgentKind, pub workspace: PathBuf,
                          pub launched_at: DateTime<Utc>, pub agent_session_id: Option<String> }
pub struct Pane { pub meta: TerminalMeta, pub pid: u32, pub dead: bool }
pub enum Listing { Panes(Vec<Pane>), NoServer }

impl Tmux {
    pub fn new(socket: String) -> Self;
    pub fn version_ok() -> bool;                       // false when missing or below 3.2
    pub fn launch(&self, meta: &TerminalMeta, argv: &[OsString]) -> io::Result<()>;
    pub fn list(&self) -> io::Result<Listing>;         // Err means unknown, never "gone"
    pub fn kill(&self, terminal_id: Uuid) -> io::Result<()>;   // a missing session is Ok
    pub fn attach_argv(&self, terminal_id: Uuid) -> Vec<OsString>;
    pub fn attach_hint(&self, terminal_id: Uuid) -> String;    // for "Copy attach command"
}
```

Decisions:

- Session name `dl-<uuid>`, always targeted exactly as `=dl-<uuid>`.
- One tmux invocation sets the options and then creates the session, so an agent that exits at once is still kept: `remain-on-exit on`, `status off`, `mouse on`, `history-limit 50000`, `escape-time 10`, `window-size latest`, `prefix None`, `prefix2 None`, `default-terminal tmux-256color`.
- Set the folder with `Command::current_dir`, not `-c`, because tmux expands formats such as `#(...)` in `-c`.
- Store `TerminalMeta` as hex-encoded JSON in the user option `@deskloft_meta`, which avoids tmux quoting. List with `|` as the field separator. Skip sessions with missing or invalid metadata.
- tmux treats a trailing `;` in an argument as a command separator. Escape it in `argv`.
- Remove `DESKLOFT_CONTROL_TOKEN`, `TMUX`, `TMUX_PANE` and `CLAUDECODE` from the environment of every tmux command.
- tmux tests use a unique socket and kill their server on drop. Without tmux they print `skipped: tmux is not installed` and return; with `DESKLOFT_REQUIRE_TMUX=1` they fail instead.

- [ ] **Step 1: Write failing tests** with `/bin/sh` or `/bin/cat` as the agent:
  - `launch_is_listed_with_its_metadata`: pid is alive, `dead == false`, metadata is equal.
  - `keeps_the_screen_of_an_agent_that_exits_at_once`: runs `sh -c 'echo boom; exit 3'`; the pane becomes dead and `capture-pane -p` contains `boom`.
  - `launches_in_awkward_folders`: for `a b`, `x;`, `#(touch pwned)` and `日本`, the agent's `pwd` equals the folder and no `pwned` file exists.
  - `hides_the_control_token`: with `DESKLOFT_CONTROL_TOKEN` set on the calling process, neither the agent's `env` nor `show-environment -g` contains it, while `DESKLOFT_TOKEN` is present. Run this in a child process so tests do not share environment changes.
  - `ctrl_b_is_not_a_prefix`: `show-options -gv prefix` prints `None`.
  - `kill_ends_the_agent`: the pid is gone within 5 seconds; a second `kill` is `Ok`.
  - `reports_no_server`: a fresh socket gives `Listing::NoServer`.
  - Pure test `parses_versions`: `tmux 3.2`, `tmux 3.6a` and `tmux next-3.7` pass; `tmux 3.1c` and `tmux 2.9` do not.
- [ ] **Step 2:** `DESKLOFT_REQUIRE_TMUX=1 cargo test terminal::tmux` fails.
- [ ] **Step 3:** Implement. Check each option against `man tmux` for 3.2 and the installed version.
- [ ] **Step 4:** The same command passes.
- [ ] **Step 5:** Commit `feat: run agents in a private tmux server`.

### Task 3: Terminal registry

**Files:** Modify `src/terminal/mod.rs`.

**Interfaces:** consumes Tasks 1 and 2. Produces:

```rust
#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)] #[serde(rename_all = "snake_case")]
pub enum TerminalStatus { Running, Exited, Lost }
#[derive(Clone)]
pub struct Terminal { pub meta: TerminalMeta, pub pid: Option<u32>, pub status: TerminalStatus }
#[derive(Clone)] pub struct Terminals { /* Arc */ }

impl Terminals {
    pub fn new(tmux: Tmux) -> Self;
    pub async fn refresh(&self) -> Vec<Terminal>;      // current list; also rebuilds after a restart
    pub async fn launch(&self, kind: AgentKind, folder: &str) -> Result<Terminal, LaunchError>;
    pub async fn remove(&self, id: Uuid) -> io::Result<bool>;  // false when unknown
    pub async fn get(&self, id: Uuid) -> Option<Terminal>;
    pub fn tmux(&self) -> &Tmux;
}
pub const MAX_TERMINALS: usize = 32;
pub const REFRESH_INTERVAL: Duration = Duration::from_secs(2);
```

Decisions: tmux runs in `spawn_blocking`. One async mutex serializes `launch`, `remove` and `refresh`, so a stale listing cannot drop a new terminal. `NoServer`, or a session missing from the listing, turns a known terminal `Lost`; an `Err` changes nothing. An already `Exited` terminal whose session vanishes is also `Lost`.

- [ ] **Step 1: Write failing tests:** `rebuilds_after_a_hub_restart` (a second `Terminals` on the same socket finds the terminal), `marks_exited_agents`, `marks_terminals_lost_when_the_server_dies` (then `launch` works again), `keeps_state_when_tmux_cannot_answer`, `removes_running_exited_and_lost_terminals`, `limits_the_number_of_terminals`.
- [ ] **Step 2:** `DESKLOFT_REQUIRE_TMUX=1 cargo test terminal::tests` fails.
- [ ] **Step 3:** Implement. Put the listing-to-state step in a pure function so `keeps_state_when_tmux_cannot_answer` needs no tmux.
- [ ] **Step 4:** The same command passes.
- [ ] **Step 5:** Commit `feat: track launched terminals`.

### Task 4: Control token, guard and HTTP routes

**Files:** Create `src/control.rs`; modify `src/origin.rs` (`is_loopback` becomes `pub(crate)`), `src/server.rs`, `src/main.rs`.

**Interfaces, produced:**

```rust
#[derive(Clone)] pub struct Control { pub terminals: Terminals, token: Arc<str> }
impl Control { pub fn new(terminals: Terminals, token: String) -> Self; }
pub fn control_token(from_env: Option<String>) -> Result<(String, bool /* generated */), String>;
pub fn control_router(control: Control, store: LabStore) -> Router;
// server.rs: AppState gains `control: Option<Control>`; build_router merges control_router when it is Some.
```

| Request | Response |
| :--- | :--- |
| `GET /api/v1/control` | `200 {"tmux": bool, "agents": [kind], "recentFolders": [string]}` |
| `POST /api/v1/terminals` `{"agentKind","workspacePath"}` | `201 {"terminalId","attachCommand"}` |
| `DELETE /api/v1/terminals/{id}` | `204`, or `404` when unknown |

Errors have the body `{"error": "<message for the user>"}`: `400` for a bad agent or folder, `409` for too many terminals, `503` when tmux is missing or too old, `500` when tmux fails. The request body limit is 16 KiB.

Decisions:

- The guard is one middleware over all control routes, including the socket. Order: loopback `Host` and no forwarding headers (`403`), then token (`401`). Reuse the constant-time `token_matches`.
- The socket token is the subprotocol `deskloft.control.<hex>`.
- An environment token under 16 characters is a startup error. A generated one is two UUIDv4 values without dashes. Print it with `println!`, not `tracing`.
- `recentFolders`: distinct `workspace_path` values from the store, newest first, at most 20, only those that `resolve_folder` accepts.
- `--control` without a usable tmux starts normally and logs a warning.
- Audit with `tracing::info!`: action, terminal ID and agent kind.

- [ ] **Step 1: Write failing tests** with `oneshot`, as in `src/server.rs`:
  - `control_routes_do_not_exist_by_default`: `404` for all three.
  - `requires_the_control_token`: none, a wrong one, and the hub token each give `401`; the right one gives `200`.
  - `control_is_loopback_only`: with the right token, `Host: 192.168.1.10:4517` and each of `Forwarded`, `X-Forwarded-For`, `X-Forwarded-Host`, `X-Forwarded-Proto` give `403`, also when a hub token is set.
  - `control_refuses_foreign_origins`: `403`.
  - `launch_reports_bad_input`: the status and `error` body per row above.
  - `unknown_request_fields_are_refused`: a body with an extra `argv` gives `4xx`.
  - `recent_folders_skip_missing_ones`.
  - `generates_or_checks_the_token`.
  - CLI: `control_and_lan_conflict` parses both flags and checks the validation error.
- [ ] **Step 2:** `cargo test control` fails.
- [ ] **Step 3:** Implement. Move hub startup out of `main` into a function if it passes 50 lines.
- [ ] **Step 4:** `cargo test` passes.
- [ ] **Step 5:** Commit `feat: add the control API behind its own token`.

### Task 5: Terminal socket

**Files:** Create `src/terminal/attach.rs`, `src/control_socket.rs`; modify `Cargo.toml` (`portable-pty`), `src/control.rs` (route).

**Interfaces, produced:**

```rust
pub struct Attachment { /* PTY master, child */ }
impl Attachment {
    pub fn open(argv: Vec<OsString>, size: Size) -> io::Result<(Self, mpsc::Receiver<Vec<u8>>)>;
    pub async fn write(&self, bytes: Vec<u8>) -> io::Result<()>;
    pub fn resize(&self, size: Size) -> io::Result<()>;
}   // Drop kills and reaps the attach client only
pub struct Size { pub cols: u16, pub rows: u16 }       // clamped to 2..=500 and 1..=300
```

Socket protocol, selected as `deskloft.terminal.v1`:

- The client's first frame must be `{"type":"resize","cols":80,"rows":24}` within 5 seconds. The hub then attaches.
- Binary frames are terminal bytes in both directions. Input frames are limited to 64 KiB.
- Close codes: `4004` unknown or lost terminal, `4008` viewer too slow, `4009` too many viewers (8 per terminal), `4000` protocol error.
- Output uses a bounded channel (64 chunks of 16 KiB). A send blocked for 10 seconds closes the socket with `4008`; the agent keeps running.
- The attach client gets `TERM=xterm-256color` and the same environment removals as Task 2, and runs tmux with `-u`.

- [ ] **Step 1: Write failing tests** over a real listener, with `cat` or a small `sh` script as the agent. Add `tokio-tungstenite` as a dev-dependency if `src/server.rs` tests offer no WebSocket client:
  - `types_and_reads`: send `hello\r`; the output contains `hello`.
  - `resizes_the_agent`: after a resize to 100x40, the agent's `stty size` prints `40 100`.
  - `closing_a_viewer_keeps_the_agent`: the pid stays alive, a new socket shows the earlier screen, and no attach client is left.
  - `shows_the_last_screen_of_an_exited_agent`.
  - `refuses_a_socket_without_the_control_token`: `401`; the hub token also gives `401`.
  - `closes_with_4004_for_unknown_terminals`, `closes_with_4000_without_a_first_resize`.
  - `never_logs_terminal_bytes`: capture `tracing` output while typing a marker; the marker is absent.
- [ ] **Step 2:** `DESKLOFT_REQUIRE_TMUX=1 cargo test control_socket` fails.
- [ ] **Step 3:** Implement. PTY reads run on a dedicated thread, and writes in `spawn_blocking`.
- [ ] **Step 4:** `DESKLOFT_REQUIRE_TMUX=1 cargo test` passes.
- [ ] **Step 5:** Update `AGENTS.md` (layout, and the exception to the raw-content rule), `docs/setup-guide.md` (tmux, `--control`, the token) and `README.md`. Commit `feat: stream terminals to the browser`.
- [ ] **Step 6:** Rebase, run all checks, run `/security-review`, open the PR, follow `jas-pr-review`, then ask the user to review the security boundary. Do not merge without their approval.

---

# PR 2: Desks for launched agents

Branch `feat/command-plane-desks`, after PR 1 merges.

### Task 6: Launch desks and their lifetime

**Files:** Create `src/desk.rs`; modify `src/model.rs`, `src/state.rs`, `src/server.rs`, `src/control.rs`, `src/main.rs`.

**Interfaces, produced:**

```rust
// AgentSession, serialized as terminalId and terminalStatus
pub terminal_id: Option<String>, pub terminal_status: Option<TerminalStatus>,

impl LabStore {
    pub async fn sync_terminals(&self, terminals: &[Terminal]);  // idempotent: adds, updates, removes
}
```

Decisions:

- A launch desk has session ID `launch:<terminal_id>`, `ControlMode::Tmux`, state `Idle`, the redacted folder and the pane PID.
- `POST /api/v1/terminals` and `DELETE` call `sync_terminals` before answering. A task calls `refresh` and `sync_terminals` every `REFRESH_INTERVAL`. Broadcast only real changes.
- `ingest_handler` clears `control_mode` from the payload. The demo calls `store.ingest` directly and is unaffected.
- For desks with a `terminal_id`: `Exited` and `Lost` force `Offline`. While `Running`, `Offline` becomes `Idle`, including after `SessionEnd`. `sweep_stale` and `eviction_candidate` never remove them. With no evictable session, a new telemetry session is still accepted.
- Removing a terminal removes its desk and its sub-agent desks.

- [ ] **Step 1: Write failing tests:** `launch_opens_a_desk`, `quiet_running_desks_are_kept` (sweep at 16 minutes and 24 hours), `exited_and_lost_desks_stay_until_removed`, `session_limit_spares_launched_desks`, `session_end_keeps_a_running_desk_online`, `events_cannot_set_control_mode` (HTTP), `demo_keeps_its_control_modes`, `sync_without_changes_broadcasts_nothing`.
- [ ] **Step 2:** `cargo test desk` fails.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `cargo test` passes.
- [ ] **Step 5:** Commit `feat: give launched agents a desk`.

### Task 7: Match telemetry to launch desks

**Files:** Modify `src/desk.rs`, `src/state.rs`, `src/model.rs`, `src/follow.rs`, `src/codex/mod.rs`, `src/jas/mod.rs`, `src/pi/mod.rs`, `src/antigravity/mod.rs`.

**Interfaces, produced:**

```rust
// EventPayload; #[serde(skip)], so outside clients cannot set it
pub session_started_at: Option<DateTime<Utc>>,
// Identity (follow.rs)
pub started_at: Option<DateTime<Utc>>,
// desk.rs, pure
pub(crate) fn matching_terminal(event: &AgentEvent, is_new_session: bool,
    sessions: &BTreeMap<String, AgentSession>, terminals: &[Terminal]) -> Option<Uuid>;
```

Rules, for top-level sessions on the hub's own host only:

- **Claude Code:** the event PID equals the pane PID. Link when the terminal has no telemetry session yet, or when the event is a `SessionStart` or creates the session. This moves the link after `/clear` and `/resume`.
- **Pi:** the session ID equals `agent_session_id`.
- **Codex, jas, Antigravity:** same kind; the folder equals the launch folder or its repository root, compared after `redact_text`; `session_started_at >= launched_at`. Link only if exactly one unlinked terminal and one unlinked session fit. Without a start time, never link.
- Start times: the first log line's timestamp for Codex and jas, and the first step's `created_at` for Antigravity, only when the transcript was read from its beginning.
- On a link, broadcast the updated telemetry session first, then `SessionRemoved` for the launch desk. A session that loses its link becomes `Readonly`.

- [ ] **Step 1: Write failing tests:** `claude_links_by_pid`, `clear_moves_the_link` (old session ends, new ID with the same PID), `late_events_do_not_move_the_link_back`, `a_nested_claude_does_not_link` (other PID), `pi_links_by_session_id`, `jas_links_by_folder_and_start`, `a_subfolder_launch_links_through_the_repo_root`, `an_older_log_found_late_does_not_link`, `ambiguous_launches_link_neither`, `sub_agents_never_link`, `other_hosts_never_link`, `links_again_after_a_hub_restart`, `the_linked_desk_is_sent_before_the_launch_desk_is_removed`, and one `reports_the_start_time` test per watcher.
- [ ] **Step 2:** `cargo test` fails on the new tests.
- [ ] **Step 3:** Implement. Matching runs under the same write lock as `ingest`.
- [ ] **Step 4:** `cargo test` passes.
- [ ] **Step 5:** Document in the setup guide which agents link reliably. Known limit: an agent of the same kind that the user starts elsewhere in the same folder, after a launch and before the launched one reports, can be linked by mistake. Commit `feat: connect launched agents to their activity`.
- [ ] **Step 6:** Rebase, run all checks, open the PR and follow `jas-pr-review`.

---

# PR 3: Control tab

Branch `feat/command-plane-terminal`, after PR 2 merges.

### Task 8: Client state

**Files:** Create `web/src/control/controlApi.ts`, `web/src/control/controlApi.test.ts`, `web/tests/store.test.ts`; modify `web/src/types.ts`, `web/src/store.ts`, `web/src/auth.ts`, `web/src/scene/layout.ts`, `web/src/scene/layout.test.ts`, `web/vite.config.ts`.

**Interfaces, produced:**

```ts
// types.ts, on AgentSession
terminalId?: string; terminalStatus?: "running" | "exited" | "lost";
// controlApi.ts
export type ControlStatus =
  | { kind: "off" } | { kind: "unauthorized" } | { kind: "unreachable" }
  | { kind: "ready"; tmux: boolean; agents: AgentKind[]; recentFolders: string[] };
export function loadControlToken(): string | null;      // sessionStorage "deskloft.controlToken"
export function saveControlToken(token: string): void;
export function controlProtocols(token: string): string[]; // ["deskloft.terminal.v1", "deskloft.control.<hex>"]
export function fetchControl(): Promise<ControlStatus>;     // 404 is off, 401 is unauthorized
export function launchAgent(kind: AgentKind, folder: string): Promise<{ terminalId: string; attachCommand: string }>;
export function removeTerminal(terminalId: string): Promise<void>;
// store.ts
selectTerminal(terminalId: string): void;  // selects its desk now, or when it arrives
```

Failed calls throw `Error` with the hub's `error` text.

- [ ] **Step 1: Write failing tests:** `selection follows a desk that links to telemetry` (select `launch:t1`, upsert `s1` with `terminalId: "t1"`, remove `launch:t1`; the selection is `s1`), `selection moves with the link after /clear`, `selectTerminal waits for the desk`, `offline desks with a terminal stay visible` (layout with `showOffline: false`), `maps control responses`, `protocols carry the token in hex`, `the token is never part of a URL`.
- [ ] **Step 2:** `cd web && pnpm test` fails.
- [ ] **Step 3:** Implement. Export `toHex` from `auth.ts`. In `vite.config.ts`, give `/api` an object with `target` and `changeOrigin: false`, so `Host` still matches `Origin`. Count kept offline desks correctly in the HUD.
- [ ] **Step 4:** `pnpm test && pnpm build` passes.
- [ ] **Step 5:** Commit `feat: track launched terminals in the web client`.

### Task 9: Terminal in the Inspector

**Files:** Create `web/src/control/ControlTab.tsx`, `web/src/control/TerminalView.tsx`, `web/src/control/terminalSocket.ts`, `web/src/control/terminalSocket.test.ts`, `web/src/control/ControlTokenForm.tsx`; modify `web/src/inspector/InspectorPanel.tsx`, `web/src/App.tsx`, `web/src/index.css`, `web/package.json`; add `attachCommand` to `GET /api/v1/control` as `terminals: [{terminalId, attachCommand}]` in `src/control.rs`.

**Interfaces, produced:**

```ts
export type TerminalPhase = "connecting" | "open" | "reconnecting" | "gone" | "unauthorized";
export function nextPhase(closeCode: number, wasOpen: boolean, status: ControlStatus): TerminalPhase;
export function splitInput(data: string, maxBytes: number): Uint8Array[]; // never splits a UTF-8 character
export function ControlTab(props: { session: AgentSession }): JSX.Element;
```

Decisions:

- The Control tab shows only when `session.terminalId` is set, and replaces the Phase 3 footer. Demo sessions therefore have no Control tab. It is the default tab for a desk just launched.
- `TerminalView` loads with `React.lazy` and is keyed by `terminalId`, so linking does not reconnect it.
- Refit on panel drag, window resize and Expand. Expand uses the window width minus 32 px and does not change the stored panel width.
- Reconnect with `reconnectDelayMs`. Close code `4004` means gone; `4008` reconnects.
- Buttons: Expand, Copy attach command, and Stop agent with confirmation. When exited or lost, the last one is Remove, without confirmation.
- Show the exited or lost status above the terminal. Never log or store terminal data.

- [ ] **Step 1: Write failing tests:** `splitInput keeps characters whole` (emoji at a boundary), `large pastes stay below 64 KiB per frame`, and `nextPhase` for `4004`, `4008`, a refused token, and an unreachable hub.
- [ ] **Step 2:** `pnpm test` fails.
- [ ] **Step 3:** Implement with `@xterm/xterm` and `@xterm/addon-fit`.
- [ ] **Step 4:** `pnpm test && pnpm build` passes, and xterm is in its own build chunk.
- [ ] **Step 5: Check in a real browser** on `--port 4617 --control` with a stub agent: `Space`, `Esc`, `0`, `H`, `[`, `]` and `1`-`9` reach the terminal and do not move the loft; a click outside restores the shortcuts; the wheel scrolls back; resize works; a hub restart reconnects after the new token is entered; a colored full-screen program renders correctly.
- [ ] **Step 6:** Update the setup guide. Commit `feat: control launched agents from the inspector`. Rebase, run all checks, open the PR and follow `jas-pr-review`.

---

# PR 4: New agent dialog

Branch `feat/command-plane-launcher`, after PR 3 merges. This PR says `Closes #9`.

### Task 10: Launch dialog

**Files:** Create `web/src/control/NewAgentDialog.tsx`, `web/src/control/launchState.ts`, `web/src/control/launchState.test.ts`; modify `web/src/App.tsx`, `web/src/index.css`.

**Interfaces, produced:**

```ts
export type LaunchView = "loading" | "control-off" | "needs-token" | "unreachable" | "no-tmux" | "no-agents" | "form";
export function launchView(status: ControlStatus | null): LaunchView;
```

Copy:

- `control-off`: "Control is off. Restart the hub with `deskloft hub --control`."
- `no-tmux`: "Launching agents needs tmux 3.2 or newer. Install it, then try again."
- `no-agents`: "No supported agent was found on the hub's PATH."

Decisions: a **New agent** button in the HUD and in the empty state. Use a native `<dialog>`, whose keys must not trigger loft shortcuts. The folder is a text input with a `datalist` of recent folders. Remember the last agent and folder in `localStorage`. Disable the button while launching. On success, close the dialog and call `selectTerminal`. On failure, keep the input and show the hub's message.

- [ ] **Step 1: Write failing tests** for `launchView`, one per view.
- [ ] **Step 2:** `pnpm test` fails.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `pnpm test && pnpm build` passes.
- [ ] **Step 5: Check in a real browser:** every view; a double click launches one agent; a bad folder shows the error and keeps the input.
- [ ] **Step 6: Real agents:** launch each of `claude`, `pi`, `jas` and `agy`. For each: send a prompt, answer an approval, interrupt, run a slash command, close and reopen the tab, restart the hub, stop. For Claude, also run `/clear` and check that the desk follows. Record the results in the PR. Codex is not installed here, so say it is untested.
- [ ] **Step 7:** Update `docs/setup-guide.md`, `README.md`, and Phase 3 in `docs/design-spec.md`. File an issue for `deskloft run` and the PTY backend, which #9 mentions and v1 leaves out. Commit `feat: launch agents from the loft`, open the PR and follow `jas-pr-review`.
