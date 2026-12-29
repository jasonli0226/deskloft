# Command Plane: Launch and Control Agents from the Loft

Status: approved on 2026-12-30. Issue: #9.

## Intent

The user runs many coding agents and does not want a terminal window for each one. DeskLoft should be the one place to start agents, talk to them and stop them.

Success means a full working session, including prompts, approvals, menus and slash commands, without opening a terminal window for an agent.

## Goals

- Start an agent in a chosen project folder from a **New agent** button.
- Use its real, fully interactive terminal in the Inspector's **Control** tab.
- Keep agents running when the browser tab closes or the hub restarts.
- Allow attaching to the same agent from an ordinary terminal.

## Non-goals for v1

- Controlling agents started outside DeskLoft. They stay watch-only.
- Control from another device, or in `--lan` mode.
- `deskloft run <agent>` and a hub-owned PTY backend without tmux.
- Custom Approve/Deny buttons, a separate prompt box, and custom launch flags.
- Windows support.

## Anti-goals

- An approval that lands on a different prompt from the one the user saw.
- A web page, or another machine, being able to run commands through the hub.
- Terminal content in logs, activity events or the `/ws` broadcast.

## Approaches

| Approach | Trade-off |
| :--- | :--- |
| **A. Browser terminal + tmux (chosen by the user)** | Agents survive hub restarts and can be attached to. Requires tmux and a small PTY layer. |
| B. Browser terminal, hub-owned PTY | Nothing to install, but a hub restart kills every agent. |
| C. Prompt box + screen snapshots on tmux | Simplest, but menus and slash commands are awkward, so terminals would still be needed. |

## User experience

**New agent.** A HUD button opens a dialog with two fields:

- **Agent:** only the supported agents found on the hub's `PATH`.
- **Folder:** recent workspaces from known sessions, or a typed path.

Launching selects the new desk and opens its Control tab. If control is off or tmux is missing, the dialog explains how to fix it.

**Control tab.** Shown only for agents launched by DeskLoft. It holds the terminal plus:

- **Expand:** widens the terminal to most of the window.
- **Stop agent:** asks for confirmation, then ends the tmux session and removes the desk. For an agent that has already exited, the button reads **Remove** and needs no confirmation.
- **Copy attach command:** for use in an ordinary terminal.

There is no Interrupt button, a change from the earlier sketch. Interrupt keys differ between agents, and the terminal already passes `Esc` and `Ctrl+C` through.

**Keyboard.** While the terminal has focus it receives every key. The loft shortcuts in `web/src/App.tsx` (`Space`, `Esc`, `0`, `H`, `[`, `]`, `1`-`9`) must not fire. The existing check for `INPUT` and `TEXTAREA` targets should already cover the xterm.js input element; a test must confirm it. A click outside the terminal returns focus to the loft.

**Agent exit.** When an agent ends by itself, the desk and its last screen stay visible, marked as exited, until the user removes them. A startup error is therefore readable.

**Several viewers.** Two browser tabs, or a tab and an attached terminal, can use one agent at the same time. All of them show the same live screen and all can type. This is accepted for v1, which has a single user.

## Architecture

```
Browser (xterm.js) <-- /ws/terminals/:id --> Hub <-- PTY: tmux attach --> tmux session --> agent
Browser (loft)     <-- /ws ----------------- Hub <-- hooks and log watchers (unchanged) -- agent
```

### tmux backend

- The hub uses its own tmux server: `tmux -L deskloft-<port>`. This keeps it apart from the user's tmux sessions and from test hubs on other ports.
- It starts with `-f /dev/null`, so the user's tmux config is not read, and sets its own options: status bar off, mouse on for scrollback, a large history limit, and `remain-on-exit` on.
- Each launch gets a UUID **terminal ID** and one tmux session. The agent is executed directly from an argument list, never through a shell string.
- Agent kind, workspace and terminal ID are stored as tmux user options. On startup the hub lists sessions and rebuilds its registry from them, so no database is needed.
- One `tmux attach` client runs in a PTY (`portable-pty`) per open browser terminal. Closing the browser terminal ends that client only.
- If the tmux server dies while the hub runs, its desks are marked as lost and can only be removed. The next launch starts a new server. After a hub restart, lost desks are gone.

### Desk lifetime

`sweep_stale` in `src/state.rs` marks quiet sessions offline and removes them 15 minutes after their last event. That would delete the desk of a running agent that sends no telemetry, and of an exited agent the user has not removed.

A desk with a `terminalId` therefore follows its terminal instead: it is never removed by the sweeper or by the session limit, only by the user. It can still turn idle when quiet, but goes offline only when its terminal has exited or is lost.

### Matching a terminal to its desk

A launch creates a desk at once. When telemetry for that agent arrives, both must become one desk:

1. **Claude Code:** match on process ID. Hooks already report the Claude PID, and the hub knows the tmux pane PID. This also survives `/clear` and `/resume`, which can change the session ID.
2. **Pi:** launch with `--session-id <uuid>` and match on that ID.
3. **Codex, jas, Antigravity:** their watchers report no PID. Match a new top-level session of the same kind and workspace. The session's own start time, taken from its log header or log creation, must be after the launch. Event timestamps and arrival time are not enough, because watchers pick up logs that are up to 10 minutes old. If more than one session or launch could match, link neither.

An unmatched agent keeps its launch desk and stays fully controllable, but without live activity. Only the Claude Code match follows a session ID change.

`AgentSession` gains an optional `terminalId`. The hub alone sets `terminalId` and `controlMode`: values for `controlMode` in `POST /api/v1/events` are ignored, because today any event can set them. The demo simulator keeps its own internal path. Remote nodes (#8) will need a trusted way to report control modes if they ever support control.

### API

All routes below require the control token.

| Route | Purpose |
| :--- | :--- |
| `GET /api/v1/control` | Available agents, recent folders, whether tmux was found, and `terminals`: the ID and attach command of each launched terminal |
| `POST /api/v1/terminals` | Launch: `{ agentKind, workspacePath }` |
| `DELETE /api/v1/terminals/:id` | End the agent if it is running, and remove its terminal and desk |
| `/ws/terminals/:id` | Binary frames carry terminal bytes; JSON text frames carry resize |

The hub accepts an agent kind, never a command line. It expands `~`, resolves the folder and requires an existing directory. Terminals, frame sizes and output buffers are bounded; a slow browser is disconnected and can reattach without affecting the agent.

## Security

Control means running code as the user, so it has a stricter boundary than telemetry.

- **Off by default.** `deskloft hub --control` enables it. Combining it with `--lan` is a startup error.
- **Separate control token.** The hub generates one at startup and prints it once to the terminal, or reads `DESKLOFT_CONTROL_TOKEN`. It is not the hub token, so hooks and telemetry clients never hold it. Without `--control`, the routes do not exist.
- **Browser handling follows #32:** entered in a prompt, kept in session storage, sent as a header or WebSocket subprotocol, and never in a URL.
- **Loopback only.** Control routes require a loopback `Host` even when a hub token is set, and reject forwarded requests, so `tailscale serve` cannot expose them. The existing `Origin` guard still applies.
- **Clean environment.** The control token is removed from the environment of tmux and every launched agent. `DESKLOFT_TOKEN` is kept when set, because Claude Code hooks need it to report to a token-protected hub. It grants telemetry access only, never control.
- **Audit log.** Launch, attach, detach and stop are logged with terminal ID, agent kind and time. Input and output are never logged.
- **Exception to the redaction rule.** Terminal bytes are unredacted and can contain secrets, file contents and prompts. They travel only over `/ws/terminals/:id`. `AGENTS.md` must record this exception.

**Known limit:** this does not protect against a process already running as the same user, which could call tmux directly.

## Constraints

- tmux 3.x on Linux and macOS. It is not installed on the user's current machine; `apt` offers 3.6a.
- New dependencies: `portable-pty` in Rust, and `@xterm/xterm` with its fit addon in `web/`. The terminal code loads only when a Control tab opens.
- The Vite dev proxy must preserve `Host` for `/api`, or the `Origin` guard may reject launch requests in dev mode.

## Testing

- **Unit:** launch arguments per agent, folder validation, registry rebuild, desk matching (including ambiguous launches, `/clear` and an older log found after the launch), desk lifetime under the sweeper and session limit, and ignored `controlMode` in events.
- **Security:** missing or wrong token, the hub token used as a control token, non-loopback `Host`, forwarded requests, foreign `Origin`, `--control --lan`, and a launched process that cannot see the control token.
- **Integration with real tmux and a stub agent:** launch, type, resize, detach, hub restart, reattach, agent exit, stop, and a killed tmux server. Skipped with a clear message when tmux is missing; CI must have it.
- **Browser:** terminal focus blocks loft shortcuts; launch and reconnect work.
- **Manual:** one real session with each installed agent.

## Delivery

1. tmux backend, registry, control token and API.
2. Desk matching and `terminalId`.
3. Control tab with the browser terminal.
4. New agent dialog.

Each PR updates the setup guide and README for what it adds. The security boundary in PR 1 needs the user's review before merge, as #9 requires.

## Left to the builder

Module layout, exact limits, tmux option values, dialog styling and reconnect timing.
