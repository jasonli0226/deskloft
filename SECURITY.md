# Security Policy

## Security Model & Defaults

DeskLoft is designed to run locally on a developer workstation or across a private LAN/Tailscale network without exposing sensitive agent data:

- **Loopback by default:** `deskloft hub` binds strictly to `127.0.0.1:4517` unless `--lan` is passed explicitly.
- **Required authentication for LAN:** `--lan` refuses to start unless a bearer token is configured via `--token` or `DESKLOFT_TOKEN`.
- **No tokens in URLs:** The web client stores the hub token in browser `sessionStorage` and authenticates WebSockets via the `deskloft.token.<hex>` subprotocol rather than query strings.
- **Host & Origin protection:** HTTP and WebSocket endpoints validate `Host` and `Origin` headers (honoring `X-Forwarded-Proto` behind a TLS reverse proxy) to guard against cross-site WebSocket hijacking and DNS rebinding.
- **No framing:** Every response of the hub forbids other pages to show it in a frame (`frame-ancestors 'none'` and `X-Frame-Options: DENY`). A hostile page can then not trick you into clicks or keys in the loft.
- **Read-only local watchers:** Built-in transcript adapters (Antigravity, Codex, `jas`, Pi) only read local session logs and never modify them.
- **Redaction before ingestion:** Home directory paths, API keys, bearer tokens, private key headers, and `.env` assignments are scrubbed before events enter hub state. Hooks and adapters do not forward raw file contents, full prompts, or command output, except a short redacted error message when a tool or turn fails. The hub drops error messages and command previews when `--lan` is enabled. Without `--lan`, it sends them only to requests that come straight from its own machine, not to those that are forwarded or have another `Host`. It cannot recognize a proxy or tunnel that uses a loopback `Host` and adds no forwarding header.
- **Control is off by default:** Only `deskloft hub --control` can launch, show and stop agents. It has its own token, which must differ from the hub token. It works only on this machine and not with `--lan`. The hub refuses control requests with forwarding headers, but it cannot recognize a proxy or tunnel that adds none. Do not forward the port.
- **Redaction only covers known patterns:** A secret in another form, such as a bare password that a failing command prints, is not recognized. It can then appear in an error message, and so in the hub state, the Inspector and the Markdown/JSON exports on the local machine. Check exports before you share them.
- **Terminals are not redacted:** The terminal of a launched agent can show secrets. Its content goes only to viewers with the control token, never into logs or hub state.
- **Launched Claude Code agents prove their events:** A telemetry client that knows only the hub's port and token cannot take over the desk of a running Claude Code agent that DeskLoft launched, or hide its approvals. This needs the key that the launch put into the environment of the agent. Sessions that you start yourself have no such proof.
- **Launched Codex, `jas`, Antigravity and Pi agents report only through their logs:** While such an agent runs, the hub ignores HTTP events about its desk, session and sub-agents.
- **No protection between programs of the same user:** Any process that runs as you, including a launched agent, can use DeskLoft's tmux server and type into other agents. It can also read the launch key of an agent. The control token does not protect against that.
- **Bounded ingestion:** HTTP event payloads are capped at 256 KiB and live hub sessions at 500.

## Supported Versions

| Version | Supported |
| :--- | :--- |
| `0.1.x` / `main` | Yes |

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues.**

Instead, report them privately via:

- **GitHub Security Advisories:** <https://github.com/jasonli0226/deskloft/security/advisories/new> (available once the repository is public)
- Or contact the repository maintainer (`@jasonli0226`) directly.

Please include:

- A clear description of the vulnerability and its potential impact.
- Minimal reproduction steps or a proof of concept.
- Affected files, endpoints, or versions.

We will acknowledge reports as soon as possible and coordinate a fix before public disclosure.
