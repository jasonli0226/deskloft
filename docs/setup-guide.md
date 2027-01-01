# DeskLoft Setup & User Manual

This guide explains how to install and run **DeskLoft** on Ubuntu (Linux) and macOS, connect supported AI coding agents, use the 3D Loft UI, and troubleshoot common issues.

---

## 1. Prerequisites

- **Rust 1.89 or newer** (stable toolchain with `cargo`) — <https://rustup.rs>
- **Node.js 20+** and **pnpm** (for building or developing the 3D web frontend)
- **Git**
- **tmux 3.2 or newer** — optional, only for [launching agents](#launch-your-first-agent)

Verify your tools:

```bash
rustc --version
cargo --version
node --version
pnpm --version
```

### tmux (Optional)

You only need tmux if you want DeskLoft to launch agents. Watching agents works without it.

```bash
# Ubuntu / Debian
sudo apt install tmux

# macOS
brew install tmux
```

Check the version, which must be 3.2 or newer:

```bash
tmux -V
```

---

## 2. Install & Build

### One Command

Clone the repository and run the start script:

```bash
git clone https://github.com/jasonli0226/deskloft.git
cd deskloft
scripts/start.sh          # add --demo for simulated agents
```

Open **`http://127.0.0.1:4517`** in your browser. The script:

- Checks for `cargo`, Node.js 20+ and `pnpm`, and names what is missing. It does not install them.
- Builds the web UI and the release binary, then runs the hub. It works from any directory.
- Passes further options to `deskloft hub`, for example `--port 4600` (see [Hub CLI Flags](#hub-cli-flags)). It sets `--static-dir` itself.
- Stops with a message when the port is already in use. It does not stop the other process.
- Asks whether to install the [Claude Code hooks](#claude-code) when they are missing or outdated. It changes your settings only after `y`. It does not ask with `--demo` or `--no-watch`, or without a terminal.

The script does not put `deskloft` on your `PATH`. For that, follow the manual steps.

### Manual Steps

From the repository root, build the web bundle once and install the `deskloft` binary:

```bash
# 1. Build the 3D web UI into ./web/dist
cd web
pnpm install
pnpm build
cd ..

# 2. Install the `deskloft` binary into ~/.cargo/bin
cargo install --path .
```

Make sure `~/.cargo/bin` is on your `PATH`, then verify:

```bash
deskloft --help
```

---

## 3. Running DeskLoft

### Standard Mode (Single Process)

Run from the repository root (or pass `--static-dir` from any directory):

```bash
deskloft hub
```

Open **`http://127.0.0.1:4517`** in your browser. When `./web/dist/index.html` exists in the current directory, `deskloft hub` serves the 3D web UI automatically. To launch `deskloft hub` from another directory, point it at the built assets:

```bash
deskloft hub --static-dir /path/to/deskloft/web/dist
```

### Launch Your First Agent

DeskLoft can also start agents for you, so you do not need a window for each of them:

1. [Install tmux](#tmux-optional) 3.2 or newer.
2. Stop the hub if it runs. Start it with control, from a shell that finds your agent, for example with `which claude`:

   ```bash
   deskloft hub --control
   ```

   Run this from the repository root, as in [Standard Mode](#standard-mode-single-process). From a clone, `scripts/start.sh --control` works too.
3. The hub prints `Control token: …`. Copy the token.
4. Open **`http://127.0.0.1:4517`** on the same machine and click **New agent**.
5. Paste the token and click **Use token**.
6. Choose the agent and enter a project folder, for example `~/projects/my-repo`. Click **Launch agent**.
7. The new desk opens with the terminal of the agent. Wait until it says **Connected**, then type your prompt there.

Press `Ctrl+Shift+Enter` to leave the terminal. **Stop agent** ends the agent. For live activity from Claude Code, install the [hooks](#claude-code) once.

[Launching & Controlling Agents](#5-launching--controlling-agents) explains the rest, also how to keep the same token.

### Demo Mode (Simulated Agents)

Preview the 3D loft with 4 simulated coding agents (Claude Code, Codex, Antigravity, Pi Agent) without connecting any real tools:

```bash
deskloft hub --demo
```

### Frontend Development Mode (Hot Reload)

Run the Rust hub and the Vite dev server in two terminals:

```bash
# Terminal 1 — Rust hub (add --demo for simulated agents)
cargo run -- hub

# Terminal 2 — Vite dev server (proxies /api and /ws to 127.0.0.1:4517)
cd web && pnpm install && pnpm dev
```

Open **`http://127.0.0.1:5173`**.

### LAN / Tailscale Access

By default `deskloft hub` binds strictly to `127.0.0.1:4517` and rejects cross-origin or non-loopback requests. To view DeskLoft from another machine on your LAN or Tailscale network, pass `--lan` together with a bearer token (`--token` or `DESKLOFT_TOKEN`):

```bash
export DESKLOFT_TOKEN="replace-with-a-strong-random-token"
deskloft hub --lan --static-dir /path/to/deskloft/web/dist
```

Open **`http://<hub-ip-or-tailscale-host>:4517`** in the remote browser and enter the token when the page asks for it. The browser keeps it until you close the tab.

Do not put the token in the address. Links with `?token=` still work: the page takes the token out of the address bar, but the browser history or a proxy log may already hold it. Plain HTTP does not encrypt the token, so prefer HTTPS, for example with Tailscale Serve.

**Behind an HTTPS proxy:** The proxy must keep the original `Host` header and send `X-Forwarded-Proto: https`. Otherwise the hub answers `403` and the page stays on "Reconnecting…".

**Command details stay on the hub's machine:** Command previews (`detail`) and error messages (`errorMessage`) can contain secrets that redaction does not know. With `--lan`, the hub never stores them. Without `--lan`, for example behind `tailscale serve`, it sends them only to requests that come straight from its own machine. It leaves them out when the `Host` is not a loopback address, or when the request has a forwarding header (`Forwarded` or `X-Forwarded-…`). The hub cannot recognize a proxy or tunnel that uses a loopback `Host` and adds no such header, for example `ssh -L` or nginx without `proxy_set_header`, so its viewers see both fields.

```mermaid
flowchart LR
    subgraph Local["Default Mode (Loopback Watch-Only)"]
        LB["Local Browser"] -- "http://127.0.0.1:4517\n(No token needed)" --> LH["deskloft hub\n127.0.0.1:4517"]
    end

    subgraph Control["Local Control Mode (--control, Loopback Only)"]
        CB["Local Browser\n(http://127.0.0.1:4517)"] <-->|"Control token + /ws/terminals/{id}\n(No --lan, rejects forwarding headers)"| CH["deskloft hub --control\n127.0.0.1:4517 + private tmux"]
    end

    subgraph Remote["LAN / Tailscale Mode (--lan --token, Watch-Only)"]
        RB["Remote Browser"] -- "HTTPS (Tailscale Serve / TLS Proxy)\nToken via sessionStorage + WS subprotocol" --> PX["Reverse Proxy\nPreserves Host +\nX-Forwarded-Proto: https"]
        PX --> RH["deskloft hub --lan\n0.0.0.0:4517\nValidates Origin + Bearer\n(Strips detail & errorMessage)"]
    end
```

### Hub CLI Flags

| Flag | Default | Purpose |
| :--- | :--- | :--- |
| `--port <PORT>` | `4517` | TCP port for HTTP API, WebSocket, and web UI |
| `--lan` | `false` | Bind `0.0.0.0` instead of `127.0.0.1` (requires `--token` / `DESKLOFT_TOKEN`) |
| `--token <SECRET>` | none | Bearer token required for `/api/v1/state`, `/api/v1/events`, and `/ws` (or set `DESKLOFT_TOKEN`) |
| `--control` | `false` | Launch and control agents in tmux, on this machine only. Not with `--lan`. Uses its own token from `DESKLOFT_CONTROL_TOKEN`, or generates one (see [Launching & Controlling Agents](#5-launching--controlling-agents)) |
| `--demo` | `false` | Spawn 4 simulated agents and disable local transcript watchers |
| `--no-watch` | `false` | Disable automatic local transcript watchers (Antigravity, Claude Code session files, Codex, `jas`, and Pi) |
| `--static-dir <DIR>` | `./web/dist` if present | Directory of built frontend files to serve |

The hub writes its logs to stderr.

---

## 4. Setting Up Agents

### How Agents Connect

```mermaid
flowchart LR
    CC["Claude Code"] -- "deskloft hook +\n~/.claude/sessions (recovery & names)" --> HUB["deskloft hub\n(:4517)"]
    CX["Codex CLI\n~/.codex/sessions"] -. "read-only tail\n(zero setup)" .-> HUB
    AG["Google Antigravity\n~/.gemini/"] -. "read-only tail\n(zero setup)" .-> HUB
    JS["jas\n~/.jas/sessions"] -. "read-only tail\n(zero setup)" .-> HUB
    PI["Pi Agent\n~/.pi/agent/sessions"] -. "read-only tail\n(zero setup)" .-> HUB
    CU["Custom / Scripts"] -- "POST /api/v1/events\n(JSON webhook)" --> HUB
    HUB -- "WebSocket /ws\n(deskloft.v1 + 10s heartbeat)" --> UI["3D Loft Web UI\n& Agent Inspector"]
    UI <== "Opt-in --control (loopback)\n/api/v1/terminals + /ws/terminals/{id}" ==> TMUX["Private tmux Server\nLaunches claude/codex/agy/pi/jas"]
```

### Agent Support Overview

| Agent | Status | Setup Required |
| :--- | :--- | :--- |
| **Claude Code** | Supported | One-time `deskloft install-hooks --write` |
| **Google Antigravity** | Supported | Automatic (zero setup) |
| **`jas` (`jas-agent`)** | Supported | Automatic (zero setup) |
| **Custom / Any Agent (Webhook)** | Supported | `POST /api/v1/events` |
| **Pi Agent (`pi`)** | Supported | Automatic (zero setup) |
| **Codex CLI** | Supported | Automatic (zero setup) |

---

### Claude Code

DeskLoft observes Claude Code via native lifecycle and tool hooks.

1. Preview the settings change (dry run — edits nothing):

   ```bash
   deskloft install-hooks
   ```

2. Apply the hooks to `~/.claude/settings.json` (respects `CLAUDE_CONFIG_DIR` if set and keeps your existing hooks). The file is replaced atomically and no copy is kept, because settings may contain secrets; a `.json.deskloft-backup` left by an older version is removed:

   ```bash
   deskloft install-hooks --write
   ```

3. Start `deskloft hub` and launch Claude Code as usual. Desks appear when a session starts or fires its next event; sub-agents appear automatically at side hot-desk pods linked to their parent desk.

**Optional flags & notes:**
- **Custom hub port:** Pass `--port <PORT>` to both `deskloft hub --port <PORT>` and `deskloft install-hooks --port <PORT> --write`.
- **Custom settings file:** Pass `--settings /path/to/settings.json`.
- **Token-protected hub:** Run `deskloft install-hooks --write` with `DESKLOFT_TOKEN` set, or pass `--token <token>`. The token is stored in `~/.config/deskloft/hook-token-<port>` (or under `$XDG_CONFIG_HOME`), which only you can read, and never in the Claude Code settings. Run the command again when the token changes. A `DESKLOFT_TOKEN` in the environment of Claude Code takes precedence. `--remove --write` deletes the stored token; for a custom port, pass the same `--port`.
- **After an update:** Run `deskloft install-hooks --write` again, because a new version can need more hooks. At startup, the hub prints this command when hooks are missing, outdated, or send to another port. It never changes your settings, and it does not check them with `--demo` or `--no-watch`. `deskloft install-hooks --ask` asks before it installs, and only when the hooks need it; `scripts/start.sh` does this for you. If it cannot read your settings, it reports the error and exits with a non-zero code; `scripts/start.sh` then starts the hub anyway. Without the `PostToolBatch` hook, a session stays in `waiting_approval` until the end of the turn after you reject a call and let Claude continue.
- **Uninstall hooks:** Run `deskloft install-hooks --remove --write`.
- **When the hub is stopped:** Hooks exit silently within a short timeout and never block Claude Code.
- **After a hub restart or a lost hook:** The hub also reads the session files in `~/.claude/sessions` (or under `$CLAUDE_CONFIG_DIR`), read-only. Running sessions, also those that wait for approval, get their desk back a few seconds after the hub starts. Such a desk shows the state, but the tool only after the next hook. Sub-agents return with their next hook. This covers interactive sessions on the machine of the hub that were not launched from DeskLoft. It needs a Claude Code version that writes these files (tested with 2.1.358). Pass `--no-watch` to turn it off.
- **Task names:** The hub reads the name of each session from the same files, and the description of each sub-agent from `~/.claude/projects/*/<session>/subagents/*.meta.json`. Labels show them as the task. Claude Code often writes these names itself, based on your prompt. The hub redacts them, cuts them to 120 characters and sends them to every browser that can open the loft. If a name is missing, the label shows the branch or the type of the sub-agent. `--no-watch` turns this off too.
- **Privacy:** Hooks forward only tool names, workspace/relative file paths, URL hostnames, sub-agent types, and summarized command names (e.g. `cargo test`). Prompts, command arguments, search patterns, and file contents are never sent. A failed tool or turn also sends a short error message (`errorMessage`, at most 400 characters), which can quote command output. It is redacted inside the hook, and the hub drops it when `--lan` is enabled and leaves it out for [other machines](#lan--tailscale-access). Redaction only covers known patterns, so the message can still contain other printed values, such as a bare password.

---

### Google Antigravity

No setup is required. `deskloft hub` automatically tails local Antigravity transcripts read-only under:
- `~/.gemini/antigravity/brain/`
- `~/.gemini/antigravity-cli/brain/`
- `~/.gemini/antigravity-ide/brain/`

and reads `conversation_summaries.db` read-only to correlate parent/sub-agent conversations.

- Conversations active within the last **10 minutes** appear immediately when `deskloft hub` starts.
- Pass `--no-watch` to `deskloft hub` if you want to disable automatic local transcript watching.
- **Known limitation:** Antigravity does not log command-execution permission prompts, so a command waiting for permission appears as a running terminal tool. Explicit questions asked by the agent (`ask_question`) do appear as `waiting_approval`.

---

### Codex CLI

No setup is required. `deskloft hub` automatically watches `~/.codex/sessions` (or `$CODEX_HOME/sessions` when set) read-only.

- Sessions active within the last **10 minutes** appear when `deskloft hub` starts. Sub-agents appear at side pods linked to their parent desk and leave when their task ends.
- Codex does not log when it exits, so its desk goes offline 10 minutes after the last activity.
- **Approvals are inferred:** Codex does not log permission prompts. A command that requests extra sandbox permissions and has no result after 3 seconds appears as `waiting_approval`. After you approve it, it keeps that state until it finishes. Other calls that run in parallel do not end it, also when they fail. Prompts for other reasons, such as the `untrusted` approval policy or MCP tools, appear as a running tool. Questions (`request_user_input`) appear as `waiting_approval` at once.
- **Privacy:** Tool names, file paths, summarized commands (e.g. `cargo test`), optional redacted human descriptions, and exit codes are emitted. Redacted command previews (`detail`) are loopback-only and stripped automatically whenever `--lan` is enabled or the [request comes from another machine](#lan--tailscale-access). Prompts, answers, reasoning, patches, and command output are never copied, except the short redacted error message of a failure (`errorMessage`, at most 400 characters), which is loopback-only like `detail`.

### `jas` (`jas-agent`)

No setup is required. `deskloft hub` automatically watches `~/.jas/sessions` (or `$JAS_HOME/sessions` when set) read-only.

- Sessions appear with their own `jas` accent color and profile name.
- Chats waiting for approval are inferred within ~2 seconds when a requested tool does not start immediately.
- Pass `--no-watch` to `deskloft hub` to disable this watcher along with the other automatic ones.

### Pi Agent (`pi`)

No setup is required. `deskloft hub` automatically watches `~/.pi/agent/sessions` (or `$PI_CODING_AGENT_DIR/sessions` when set) read-only.

- Pi does not log when it exits, so its desk goes offline 10 minutes after the last activity.
- Sessions stored elsewhere (`--session-dir`, `sessionDir`, or `PI_CODING_AGENT_SESSION_DIR`) are not picked up.

---

### Custom Agents via Webhook (`POST /api/v1/events`)

Any local script, harness, or agent can push canonical events directly to the hub:

```bash
curl -X POST http://127.0.0.1:4517/api/v1/events \
  -H "Content-Type: application/json" \
  -d '{
    "eventId": "evt-001",
    "sessionId": "my-agent-1",
    "hostId": "dev-box",
    "agentKind": "custom",
    "timestamp": "2026-01-01T12:00:00Z",
    "type": "tool_start",
    "payload": {
      "displayName": "My Custom Agent",
      "toolName": "edit_file",
      "target": "src/main.rs",
      "workspacePath": "~/projects/my-repo",
      "gitBranch": "main",
      "pid": 12345
    }
  }'
```

If the hub was started with `--token` / `DESKLOFT_TOKEN`, include `-H "Authorization: Bearer $DESKLOFT_TOKEN"`.

Use a new `eventId` for every event: the hub ignores an ID it has already seen for that session, so retries are safe. The answer is `202` with the session. It is `202` with `null` if the hub ignored a late event of a [launched agent that was removed](#desks-of-launched-agents). Event bodies are limited to 256 KiB, and the hub keeps at most 500 sessions (offline ones, then the oldest, are removed first). Desks of [launched agents](#desks-of-launched-agents) are never removed for this limit, so they can add up to 32.

**Canonical values:**
- `agentKind`: `claude-code`, `codex`, `antigravity`, `pi-agent`, `jas`, `custom`
- `type`: `session_start`, `state_change`, `tool_start`, `tool_end`, `subagent_spawn`, `subagent_end`, `approval_requested`, `error`, `session_end`
- `payload.state` (optional): `offline`, `idle`, `thinking`, `reading`, `coding`, `terminal`, `browsing`, `waiting_approval`, `error`
- `payload.toolCallId` (optional): your ID of the tool call. Send the same ID in the `tool_start`, `approval_requested`, `tool_end` and `error` events of one call. Then other calls that run in parallel do not end its `waiting_approval` state. Without IDs, the next tool event ends it.

All user-facing strings (`displayName`, `workspacePath`, `gitBranch`, `toolName`, `target`, `description`, `detail`, `errorMessage`) pass through the hub's redaction pipeline before entering state; `detail` and `errorMessage` are stripped automatically whenever `--lan` is enabled or the [request comes from another machine](#lan--tailscale-access). Redaction only covers known patterns, such as API keys, bearer tokens and `NAME=value` secrets. Error messages can still contain other printed values, so check exports before you share them. To dismiss a desk manually, call `DELETE /api/v1/sessions/<sessionId>` (same origin/token rules; returns `204` or `404`). The desk of an [agent that DeskLoft launched](#desks-of-launched-agents) answers `409`: remove its terminal instead. `controlMode` in an event is ignored, because only the hub sets it. `timestamp` is only for display: the hub uses the time at which it received the event to decide when a desk goes idle, offline or away.

---

## 5. Launching & Controlling Agents

![Launching and Controlling an Agent in DeskLoft](assets/deskloft-control.gif)

`deskloft hub --control` can start agents, show their terminals and stop them. The agents run in tmux, so they keep running when the hub stops.

Each launched agent has a desk in the 3D loft. Its [Control tab](#use-the-terminal-in-the-loft) holds the terminal. For the short way, see [Launch Your First Agent](#launch-your-first-agent).

This needs [tmux](#tmux-optional). Without `--control`, the hub only watches agents, and the addresses in this section do not exist.

### Start the Hub with Control

```bash
deskloft hub --control
```

From a clone, `scripts/start.sh --control` works too. `--control` needs a fixed port, so `--port 0` is refused.

The hub prints a new **control token** at each start:

```text
Control token: 3f9c…
```

To keep the same token, store one in a file that only you can read. It needs at least 16 characters, without spaces:

```bash
(umask 077 && openssl rand -hex 32 > ~/.deskloft-control-token)
```

Set it only for the hub command:

```bash
DESKLOFT_CONTROL_TOKEN="$(cat ~/.deskloft-control-token)" deskloft hub --control
```

A token that you set is not printed. Avoid a plain `export DESKLOFT_CONTROL_TOKEN=…`: agents that you start by hand from that shell inherit it.

- **Keep it secret.** Whoever has the control token can run agents as you. It is not the hub token (`DESKLOFT_TOKEN`), and the two must differ. Agents that the hub launches do not get it in their environment.
- **Agents are not isolated from each other.** Every program that runs as you, also a launched agent, can use DeskLoft's tmux server and type into other agents. The control token does not protect against that.
- **This machine only.** `--control` does not work together with `--lan`. The hub also refuses control requests with a forwarding header (`Forwarded` or `X-Forwarded-…`), which Tailscale Serve and many other proxies add.
- **Do not forward or tunnel the port,** for example with `ssh -L` or `socat`. The hub cannot recognize a proxy that adds no such header. Then only the control token protects your machine.
- **Logs go to stderr, the generated token goes to stdout.** `2> hub.log` stores only logs. If you capture stdout, also together with stderr (`> hub.log 2>&1`), the file contains the generated token.

### Launch an Agent

Click **New agent** in the top bar. If the loft is empty, the button is also in the middle of the page.

- **Token:** The dialog asks for the control token if this browser tab does not have it yet.
- **Agent:** The dialog lists the agents that the hub finds: `claude`, `codex`, `agy`, `pi` and `jas`. The hub looks in the `PATH` it was started with.
- **Folder:** Type a full path, or one that starts with `~/`. The field suggests your recent folders. The line below it shows the folder that will be used.
- **Launch agent** starts it. The dialog closes, the new desk is selected, and its terminal gets the focus when it is connected.

**Wait for the terminal before you type.** What you type right after a launch is ignored until the terminal is connected. If you type anyway, a notice tells you so. The terminal then gets the focus after you stop typing for a second. An `Enter` that you still hold down from the launch does nothing.

The browser remembers the agent and the folder of your last launch. If something is wrong, for example with the folder, the dialog stays open, tells you why and keeps your input.

**If the answer of the hub is lost,** the dialog says that the agent may have started anyway. Look for its desk before you try again. Otherwise you may get two agents. The dialog waits up to 65 seconds for an answer.

You can close the dialog during a launch, with `Esc` or `✕`. The agent still starts, but the loft does not switch away from another agent that you have selected. If the launch fails meanwhile, the button says **Launch failed**, or **Launch unclear** if the agent may have started anyway. Click it to see why.

The agent starts with its own settings. The dialog has no options for the model or for permissions.

**First start of an agent:** Some agents ask questions when they run for the first time, for example about colors or your account. If this setup stops in the loft, run the agent once in a normal terminal and finish it there. Then launch it again. We have seen this with `agy`.

The hub keeps up to 32 terminals. Agents that have ended count until you remove them.

### Use the Terminal in the Loft

1. Open **`http://127.0.0.1:4517`** on the machine that runs the hub. Do not use `localhost` here: it can lead to another program, which would then get your token.
2. Select the desk of a launched agent and open the **Control** tab. A new agent that has not reported any activity yet opens it by itself. Agents that you started outside DeskLoft have no such tab.
3. Enter the control token if the tab asks for it. The browser tab keeps it until you close the tab.
4. Click the terminal and type. Right after a [launch](#launch-an-agent) it gets the focus by itself.

**Keys:** While the terminal has the focus, all keys go to the agent, also `Esc`, `Tab` and the loft shortcuts. The frame around it is then blue. Press **`Ctrl+Shift+Enter`** to leave the terminal, or click outside it. Then the loft shortcuts work again. After `Ctrl+Shift+Enter`, `Shift+Tab` goes to the buttons and `Tab` goes back into the terminal. The browser keeps a few keys for itself, such as `Ctrl+W` and `Ctrl+T`.

- **New line:** `Shift+Enter` inserts a new line in agents that support extended keys (such as Claude Code, Pi and jas); programs that do not ask for extended keys ignore it. `Ctrl+J` also inserts a new line in many agents.
- **Paste:** `Ctrl+Shift+V`, or `Cmd+V` on macOS. Several lines arrive as one paste if the agent supports that. Control characters are removed.
- **Copy:** Hold `Shift` (macOS: `Option`) and drag to select. Then press `Ctrl+Insert` (macOS: `Cmd+C`).
- **Scroll back:** Use the mouse wheel. While you are scrolled back, the agent does not get what you type, also not an approval. A yellow hint below the terminal tells you so. Press `q` or scroll down to the end, and then type. This applies to all viewers of the same terminal.
- **Links** in the terminal are plain text. Programs in it cannot change your clipboard or the window title.

**Buttons:**

- **Expand** makes the panel almost as wide as the window. It ends when you choose another tab or another desk. Your normal panel width does not change. The button is missing if the window has no more room.
- **Copy attach command** copies the command that opens this agent in a [normal terminal](#attach-from-a-normal-terminal).
- **Stop agent** asks first. Then it ends the agent, by force if needed, and removes the desk. A program that the agent started can survive if it ignores the hangup signal. Look for it with `ps` and end it yourself.
- **Remove** replaces it when the agent has exited or is lost. It does not ask.

You can open the same agent in several browser tabs. All of them can type. The terminal has the size of the tab that was used last.

**When the hub restarts,** the terminal connects again by itself, and the agent keeps running. A generated token changes at each start, so the tab then asks for the new one. If you were typing in the terminal, the token field takes the focus and ignores the keys until you pause for a second. Anything you type while the terminal is not connected is dropped.

**When the terminal closes while you type,** for example because the agent was removed or tmux ended, your next keys do nothing. They do not reach the loft or a button. A notice tells you so. Click, or press `Tab` or `Ctrl+Shift+Enter`, to go on.

**When another agent resumes the session** that you are looking at, the tab does not switch to that agent. The Inspector stays with the terminal you chose. It can close for a moment until the desk of that terminal is back.

### Desks of Launched Agents

Each launched agent gets a desk at once, even before it reports any activity.

- **Running:** The desk stays, also when the agent is quiet for hours. It then shows as idle.
- **Exited:** The agent has ended. The desk goes offline and stays visible until you remove it. The **Control** tab shows the last screen. If its top is missing, scroll up with the mouse wheel.
- **Lost:** tmux no longer has the terminal, for example after `kill-server`. The desk goes offline and stays while the hub runs. After a hub restart it is gone.

Only you remove these desks. Use **Stop agent** or **Remove** in the [Control tab](#use-the-terminal-in-the-loft), or the `DELETE` request [for scripts](#launch--stop-from-a-script). Both also stop an agent that still runs. These desks have no **Dismiss** button. The desks of its sub-agents go too. You can dismiss a sub-agent desk by itself.

A removed desk stays away, also if the agent was stopped in the middle of its work. If you resume the session in another terminal, it gets a normal desk. For Claude Code this happens with the first event that shows the new process, usually at the start or your next prompt. For the other agents it happens with their first activity more than 5 seconds after the removal.

`GET /api/v1/state` shows the `terminalId` and the `terminalStatus` (`running`, `exited` or `lost`) of these desks.

**One desk per agent:** When a launched agent reports its first activity, that session takes over the desk. How well this works depends on the agent:

- **Claude Code** links reliably if the [hooks](#claude-code) are installed. The hub compares process IDs, and a key that only the launched agent has. After `/clear` or `/resume`, the desk follows the new session. The old session goes offline and leaves after 15 minutes. Without the hooks, the desk shows no activity.
  - While the launched agent runs, the hub ignores events about its session, and about its sub-agents, that come without this key. If you open the same session in a second terminal, its activity and its approvals do not show until the launched agent has ended.
  - The `deskloft` program in your hooks must be as new as the hub. An older one does not send the key, so the session gets a desk of its own. Agents that an older hub launched have no key and link by process ID alone, until you launch them again.
- **Pi** links reliably. The hub chooses the session ID at the launch. A session that you start later inside Pi gets its own desk.
- **Codex, jas and Antigravity** do not report a process ID. The hub compares the folder and the start time of the session. The session must start after the launch, in the launch folder or at the root of its Git repository. An older session that you resume does not link. A new session that you start later inside the same agent gets its own desk. Runs without a UI, such as `jas run` and `codex exec`, never link.
- **Antigravity** has two more rules. Only conversations of the command-line program `agy` can link, not those of the app or the IDE. And the hub uses the folder that Antigravity saves for the conversation. It reads this about every 10 seconds, so for a short time you can see two desks.

While a launched Codex, jas, Antigravity or Pi agent runs, the hub reads its activity only from its logs. It ignores events about its desk, session and sub-agents that a program sends to `/api/v1/events`.

While you launch Codex, jas or `agy`, the hub links no session of the same kind in that folder, or at the root of its Git repository. It decides with the next activity after the launch.

If more than one session or launch fits, the hub links none of them, also not later. You then see one desk for the terminal and another one for the activity. To get one desk, remove the terminal and launch the agent again. The hub also never links folders with a very long path, or with a path that looks like it contains a secret.

**Resume elsewhere:** The agent of a launched desk ends, and you resume its session in another terminal. The session then becomes a normal desk again, with its own activity. The ended terminal gets its offline desk back. Claude Code leaves the ended terminal with the first event that shows the new process, usually at the start or your next prompt. The other agents leave it with their first activity more than 5 seconds after the end.

**Known limit:** You launch Codex, jas or `agy`, and then start the same program yourself in the same folder. If yours reports first, the hub can link it by mistake. The desk then shows the activity of your agent, but its terminal is that of the launched one. After a hub restart, the hub links again by the same rules, so this can happen then too.

The same mistake is possible in two other cases:

- You start a new session inside a launched Codex, jas or `agy`. Another launched agent of the same kind in the same folder has not reported yet. The hub can then link the new session to that other agent.
- You launch Codex, jas or `agy` in a subfolder of a Git repository. Then you start the same program yourself at the root of the repository. The hub can link yours to the launched one.

### Attach from a Normal Terminal

Use **Copy attach command** in the Control tab, or the `attachCommand` from the [launch answer](#launch--stop-from-a-script). It looks like this:

```bash
tmux -L deskloft-4517 -f /dev/null attach -t '=dl-<terminalId>'
```

- **To leave, close the terminal window.** The agent keeps running.
- **The tmux prefix key is off,** so `Ctrl+B` and all other keys reach the agent.
- **The mouse scrolls and copies:** The wheel scrolls back, and dragging selects and copies text. While you are scrolled back, the agent does not get what you type, and tmux shows your position in the top right corner. `q` or scrolling to the end returns. tmux's right-click menus are off, because they can split or kill the terminal.
- **Inside your own tmux,** the command works too, but your own prefix key still belongs to your tmux.

DeskLoft uses its own tmux server, one for each hub port: `deskloft-<port>`. It is separate from your tmux sessions, and it does not read your tmux config.

### When the Hub Is Gone

Agents survive a hub restart. Start the hub again on the same port, and it finds them and shows their desks.

**New agents may get old variables.** While any terminal is still open, agents that you launch after a restart get the environment of the first launch. A changed API key, for example, does not reach them. Only these variables are current: `DESKLOFT_TOKEN`, `PATH`, and the display, SSH and Kerberos variables that tmux updates itself, such as `DISPLAY` and `SSH_AUTH_SOCK`. To change the others, remove all terminals first, also those of ended agents. Then start the hub with the new environment.

You can also list and stop agents without the hub:

```bash
# List the agents
tmux -L deskloft-4517 -f /dev/null list-sessions

# Stop one agent
tmux -L deskloft-4517 -f /dev/null kill-session -t '=dl-<terminalId>'

# Stop all agents of this hub
tmux -L deskloft-4517 -f /dev/null kill-server
```

These commands only hang up. Unlike the hub, they do not use force on an agent that ignores that.

### Launch & Stop from a Script

You do not need this for the loft. First read the control token into the shell. This works in bash and zsh: paste the token and press Enter. It is not shown, and it does not get into the shell history. Do not export the variable, or programs that you start from this shell get the token:

```bash
read -rs DESKLOFT_CONTROL_TOKEN
```

For a token in a file, use `read -r DESKLOFT_CONTROL_TOKEN < ~/.deskloft-control-token` instead.

`printf` passes the token to `curl` through a pipe, so it does not show up in the process list:

```bash
auth() { printf 'Authorization: Bearer %s\n' "$DESKLOFT_CONTROL_TOKEN"; }

# Agents that you can launch, recent folders, and launched terminals
auth | curl -H @- http://127.0.0.1:4517/api/v1/control

# Launch an agent
auth | curl -H @- -X POST http://127.0.0.1:4517/api/v1/terminals \
  -H "Content-Type: application/json" \
  -d '{"agentKind": "pi-agent", "workspacePath": "~/projects/my-repo"}'

# Stop it, or remove one that has already ended
auth | curl -H @- -X DELETE "http://127.0.0.1:4517/api/v1/terminals/<terminalId>"
```

- `agentKind` is `claude-code`, `codex`, `antigravity`, `pi-agent` or `jas`.
- `workspacePath` is a full path, or one that starts with `~/`.
- The launch answers with the `terminalId` and the `attachCommand` for a [normal terminal](#attach-from-a-normal-terminal). The first request lists both for all launched terminals, oldest first, also for ended agents.

### Terminal WebSocket

`ws://127.0.0.1:4517/ws/terminals/<terminalId>` streams one terminal. Up to 8 viewers can share a terminal, and all of them can type. Closing the socket leaves the agent running.

- **Subprotocols:** Offer `deskloft.terminal.v1` and `deskloft.control.<control token in hex>`. A client that can set headers may send `Authorization: Bearer` instead of the second one.
- **First message:** Send `{"type":"resize","cols":80,"rows":24}` as text within 5 seconds. Send it again when the size changes.
- **Terminal bytes:** Binary messages carry them in both directions. A message to the hub may have up to 64 KiB.

| Close code | Meaning |
| :--- | :--- |
| `1000` | The viewer was detached. The terminal is still there. |
| `1001` | The hub stops. The agent still runs. |
| `1011` | The hub could not attach. |
| `4000` | Wrong, missing or oversized message |
| `4004` | The terminal is unknown, removed or lost |
| `4008` | Output or input was blocked for 10 seconds. Connect again. |
| `4009` | The terminal already has 8 viewers |

**Privacy:** Terminal bytes are not redacted and can show secrets. They travel only over this WebSocket. The hub logs when an agent is launched, attached to, detached from or stopped, with its terminal ID, but never what was typed or shown.

---

## 6. Using the 3D Loft UI

![DeskLoft 3D Loft UI and Agent Inspector Demo](assets/deskloft-demo.gif)

### Camera & Selection
- **Left-drag:** Orbit camera around the loft
- **Scroll wheel:** Zoom in / out
- **Right-drag:** Pan camera
- **Click any desk or sub-agent pod:** Smoothly focus camera and open the right-side Agent Inspector

### Keyboard Shortcuts

| Key | Action |
| :--- | :--- |
| `Space` | Jump to the next agent that needs approval, the longest wait first (agents that [may be gone](#approvals-of-agents-that-may-be-gone) last), and then to agents with an error |
| `1` – `9` | Focus primary desk #1–#9 |
| `[` / `]` | Step to previous / next visible agent in the inspector |
| `Esc` or `0` | Close inspector and reset camera to Overview |
| `H` | Hide / restore HUD overlays (approval alerts and the approvals button stay; opening an approval restores the HUD) |

### Keyboard, Screen Readers and Reduced Motion
- **All agents without the 3D scene:** The **`N agents ▾`** button in the top bar lists every agent with its project, task and state, sub-agents below their parent. Choose one to open it in the Inspector. `Esc` closes the list.
- **Inspector:** The focus moves to its title when it opens, and back to the button that opened it when it closes. In the tabs, `←` / `→`, `Home` and `End` move the focus, and `Enter` opens the tab. The left edge can have the focus too: `←` / `→` change the width.
- **Announcements:** Screen readers read each new approval with the project and the tool.
- **Reduced motion:** If your system asks for less motion, agents hold still and move to the lounge at once, and the camera jumps instead of flying.

### Top Bar Controls
- **New agent:** [Launches an agent](#launch-an-agent) in a folder. Without `--control`, the dialog tells you how to turn it on. In demo mode, the button is only there if the hub also runs with `--control`.
- **Lighting (`Auto | Day | Evening`):** `Auto` switches to Day between `06:00–17:59` and Evening between `18:00–05:59` local time. Your choice persists in `localStorage`.
- **Approval Alerts (`Alerts off / Alerts on / Sound only`):** When enabled, DeskLoft plays a chime and shows a desktop notification whenever an agent stays in `waiting_approval` for more than 1.5 seconds while the tab is unfocused. Clicking the notification focuses that desk.
  - Keep the DeskLoft tab open for alerts to fire.
  - Browser notifications require `localhost` or HTTPS; over plain HTTP on a LAN, only the audio chime plays.
- **Offline Desks (`Show offline (N) / Hide offline (N)`):** Exited desks are hidden by default to prevent clutter and removed automatically 15 minutes after their last event (30 seconds for finished sub-agents). Desks of [launched agents](#desks-of-launched-agents) stay until you remove them. Toggle this button to inspect recently exited sessions.

### Narrow Windows and Phones
- **Below 1180 px:** Lighting, alerts and offline desks move into the **`Settings ▾`** menu of the top bar.
- **Below 900 px:** The approval and error buttons get a row of their own, and the Inspector is a sheet at the bottom with the scene above it. It has no width controls, and terminals have no **Expand** button.
- With up to four agents, a phone does not show all desks at once. Drag the scene, or open agents from the **`N agents ▾`** list.

### Many Agents
The room grows with the number of main agents, and the overview camera moves back to show all of it:

- **Desks:** Up to 16 main agents have a desk. Agents keep their desk while they work, so the room gets smaller again once the agents at the outer desks are idle or gone.
- **More than 16:** Agents that need approval or failed get a desk first, then working ones, then idle ones. The others are listed under **`+N more`** in the top bar. Click one to open it in the Inspector.
- **Desk labels:** The first line names the agent, its project (the last folder of the workspace) and the state. The second line names the task: the [session name or sub-agent description](#claude-code) of Claude Code, or else the branch or the sub-agent type. The third line shows the current tool. The dot shows the agent kind by color, and the border shows the state. Long names are cut. Hover over a label for the whole name, or click it to open the agent. With more than 6 agents at desks, a label shows only the agent, the project and the task, unless the agent is selected, needs approval or has an error. Sub-agents then show only their task, also if a desk has several of them. Labels of sub-agents move up until they no longer cover the other labels of their desk, and a thin line connects each of them with its agent. Labels of different desks can still cover each other: move the mouse over one to bring it to the front. Labels of agents that need approval or have an error always stay on top.
- **Sub-agents:** Up to 6 sit next to their parent's desk. A `+N sub-agents` label counts the rest, which you find in the **Sub-Agents** tab of the Inspector. The tab lists the direct sub-agents of the selected agent, so open a sub-agent to see its own.

### Wall Screen
The screen on the back wall shows who needs you right now, most urgent first:

- **Header:** How many main agents need approval, failed, are working or are idle. It turns amber when an agent needs approval, or red when an agent failed and none needs approval.
- **Rows:** Up to 4 main agents with name, workspace folder and state. `+N more` counts the rest.
- **Right column:** How long an agent has waited for approval, or the time since it failed (`4m`), or the number of active sub-agents for working ones (`+2`).
- A sub-agent that needs approval or failed moves its parent's row up. Offline agents are not shown.

### Agent Inspector Panel
- **Layout & Navigation:** Clicking any desk or sub-agent pod (or pressing `1`–`9` / `Space`) opens the right-side Inspector Panel (`380px`–`780px` draggable left edge, persisted in `localStorage`, plus a **Wide / Compact** toggle). Use `‹` / `›` (`[` / `]`) to step between visible agents, **Focus** to re-center the 3D camera on the selected desk, **Mute** to silence approval chimes and desktop notifications for that single session, and **Dismiss** to remove a stuck or finished desk immediately (`DELETE /api/v1/sessions/<id>`). [Launched agents](#desks-of-launched-agents) have no Dismiss button. They have a **Control** tab with their [terminal](#use-the-terminal-in-the-loft) instead. Their mute follows the terminal, also to the new session after `/clear`, and it survives a hub restart. While the desk waits for its session to link again, alerts can sound.
- **Live Focus Banner:** Highlights the active `tool · target` and switches to amber for `waiting_approval` or red for `error`. In `waiting_approval` it shows the description, the full command (redacted, and cut after 320 characters), how long the agent has waited, and where to answer: the terminal on its host, or a button to the **Control** tab for launched agents. The command is missing with `--lan`, on other machines, and for agents that do not report it. In `error` it also shows the reason with a Copy button, or "No details reported by the agent" when there is none, which is always the case with `--lan` and on other machines.
- **Overview & Quick Actions:** Shows live KPIs (click **Errors** to open the timeline with only the errors, also after the agent has moved on), one-click copy buttons (`cd <workspace>`, `claude --resume` / `codex resume` for top-level sessions, session ID, PID), Markdown/JSON activity export, full environment metadata, proportional activity breakdown, and **Recent Files & Commands** (click any row to expand every matching call and copy the target).
- **Filterable Timeline & Sub-Agents:** Filter the timeline by `All`, `Coding`, `Terminal`, `Reading`, `Errors`, or `Approvals`; consecutive identical states collapse with a `×N` badge, and clicking any row expands full details (error message with Copy, redacted description, wrapped target and loopback-only redacted command detail with Copy, tool, state, exact timestamp, tool/step duration, exit code, and collapsed occurrences). The hub retains up to 150 recent entries per session. Sessions with parent, child, or sibling sub-agents expose a **Sub-Agents** tab with live elapsed times and one-click jump.

### Approvals of Agents That May Be Gone
An approval stays until the agent reports that you answered it. For some agents, the hub cannot check whether the process still runs: Codex, `jas` and custom agents that report no PID, and agents on other machines. If such an agent is killed while it waits, its approval would stay without an explanation. So after 15 minutes without an event, the desk label says **may need approval**, and the Inspector explains why. For Codex and `jas` it can take up to 30 minutes, because the hub counts them as active for the first 15. The approval can still be real, so it stays in the list, after the others. If the agent has ended, click **Dismiss**. Agents launched from DeskLoft do not get this mark while their terminal runs.

### Approvals in Other Tabs and Without the HUD
The tab title starts with the number of agents that need approval, for example `(2) DeskLoft`, or with `Hub lost` when the page has no connection. When the HUD is hidden, the button with the number of approvals stays. Opening an approval with the button, `Space` or a notification brings the HUD back, so that the Inspector shows what the agent asks for.

### Sources That Stop Working
The hub watches the logs of each kind of agent. If one of these sources fails or hangs, its agents are missing from the loft. The top bar then says `Not watching: Codex`, for example. The hub tries a failed source again after 5 seconds, and its log tells the reason. A source that hangs writes nothing to the log and needs a restart of the hub.

An empty loft lists the sources that work and the time of the last Claude Code hook. The same details are in `/api/v1/health` (`sources`, `last_hook_at`); its `status` is `degraded` while a source does not work.

### Lost Hub Connection
When the page loses the hub, the loft turns dark and gray, all agents stop moving, and a notice shows the age of the data ("Last update 12s ago"). The states are the last known ones, so check your agents in their terminals. The page reconnects by itself, and then shows the current states.

A network can also break without closing the connection, for example when a remote computer changes its Wi-Fi. The hub therefore sends a heartbeat every 10 seconds, and the page counts the hub as lost after 30 seconds without any message. In a background tab this can take up to about 90 seconds, because browsers slow down its timers. A hub from before this feature sends no heartbeats, so the page then notices only a closed connection.

### Agent Lifecycle in the Loft
- **Working:** Buddy sits at its desk, types/reads/runs terminal commands with matching screen activity and live `tool · target` in its label.
- **Idle:** Buddy walks over to the lounge sofa and automatically cycles through expressive idle activities — napping with a snoring bubble and rising `Zzz`s, scrolling a glowing phone, sipping a steaming mug of coffee, listening to music with headphones and floating notes, or stretching with a yawn — while keeping any still-running sub-agent pods visible at its desk. Open an idle agent in the Inspector to pin a specific **Lounge Activity** or return it to `Auto`.
- **Offline:** Session exits (or its local PID terminates); desk is hidden unless **Show offline** is enabled. Desks of [launched agents](#desks-of-launched-agents) are always shown.

---

## 7. Troubleshooting

| Symptom | Likely Cause & Fix |
| :--- | :--- |
| **`http://127.0.0.1:4517` returns `404`** | The frontend bundle has not been built or `deskloft hub` was started outside the repo. Run `cd web && pnpm build`, then start `deskloft hub --static-dir /path/to/deskloft/web/dist`. |
| **Claude Code is running, but no desk appears** | 1. Verify hooks are installed: `deskloft install-hooks` should print `Settings are already up to date.`<br>2. Check hub health: `curl http://127.0.0.1:4517/api/v1/health`.<br>3. Test hook delivery with verbose stderr: `echo '{"session_id":"test","hook_event_name":"SessionStart"}' \| deskloft hook --verbose`.<br>4. If using a custom port or a token, ensure both the hub and hooks match. Status `401` in step 3 means the token is missing or wrong: run `deskloft install-hooks --token <token> --write`. |
| **Antigravity, `jas`, or Pi session does not appear** | Make sure `deskloft hub` was started *without* `--demo` and *without* `--no-watch`, and that the conversation had activity within the last 10 minutes. |
| **`Address already in use`, or `port 4517 is already in use` from `scripts/start.sh`** | Another `deskloft hub` instance is already running. Stop the existing process or choose another port with `deskloft hub --port 4518` (and update Claude hooks via `deskloft install-hooks --port 4518 --write`). |
| **Approval alerts show `Sound only`** | Browser notifications are blocked or unavailable (e.g., plain HTTP on a LAN IP). Allow notifications in browser site settings on `localhost`, or serve behind HTTPS/Tailscale Serve. |
| **The page keeps asking for a token** | The token does not match the one the hub was started with (`--token` or `DESKLOFT_TOKEN`). |
| **`--lan` exits immediately with an error** | Non-loopback binding requires authentication. Set `DESKLOFT_TOKEN` or pass `--token <secret>` alongside `--lan`. |
| **The hub says `--control needs tmux 3.2 or newer`, the New agent dialog asks for tmux, or a launch answers `503`** | tmux is missing or too old, or the checks before the launch took too long; the message tells which. Nothing was started. Check tmux with `tmux -V` and [install it](#tmux-optional). |
| **Control requests answer `401`** | The control token is missing or wrong. A generated token changes at each start. The hub token does not work here. |
| **Control requests answer `403`** | The request came through a proxy that adds forwarding headers, from another website, or with an address that is not local. Use `http://127.0.0.1:<port>` on the machine that runs the hub. |
| **The Control tab or the New agent dialog says that the hub cannot be reached, or refuses control** | The hub does not run, or the page came through a proxy. Start the hub, and open `http://127.0.0.1:<port>` on the same machine. |
| **The Control tab or the New agent dialog asks for the token again** | The hub was restarted and has a new token, or the token is wrong. To keep one token, [set it yourself](#start-the-hub-with-control). |
| **The New agent dialog says `Control is off`, or control addresses answer `404` or `405`** | The hub runs without `--control`. [Restart it](#start-the-hub-with-control) with that option. |
| **`--control` and `--lan` stop with an error** | Control is for the local machine only. Leave out one of the two. |
| **An agent is missing in the New agent dialog, or a launch says `This agent is not installed or cannot be launched`** | The agent is not on the `PATH` of the hub. Start the hub from a shell where, for example, `which claude` finds it. |
| **An agent does not get past its first questions** | Run it once in a normal terminal and finish its setup there. Then [launch it](#launch-an-agent) again. |
| **An agent ends at once** | Its last screen stays in the **Control** tab until you remove it. You can also read it with `tmux -L deskloft-4517 -f /dev/null capture-pane -p -S - -t '=dl-<terminalId>:'`. Keep the `:` at the end. |
| **Agents still run after the hub stopped** | This is intended. Start the hub again on the same port, or [stop them by hand](#when-the-hub-is-gone). |
