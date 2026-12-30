# Contributing to DeskLoft

Thank you for your interest in contributing to **DeskLoft**. This guide covers local development setup, coding and security standards, and how to submit pull requests.

## Prerequisites

- **Rust 1.89 or newer** (stable toolchain with `cargo`) — <https://rustup.rs>
- **Node.js 20+** and **pnpm**
- **Git**

## Local Development Setup

```bash
git clone https://github.com/jasonli0226/deskloft.git
cd deskloft

# Install frontend dependencies
cd web && pnpm install && cd ..

# Terminal 1: run the Rust hub (add --demo for simulated agents)
cargo run -- hub --demo

# Terminal 2: run the Vite dev server (http://127.0.0.1:5173)
cd web && pnpm dev
```

## Verification Checks

Run the relevant checks before opening or updating a pull request:

```bash
# Rust hub, adapters, redactor, and API tests
cargo test

# Frontend unit tests, TypeScript check, and production bundle
cd web && pnpm test && pnpm build
```

Prefer test-driven development (a failing test first) for state reducers, redactors, adapters, and protocol parsers.

## Project Layout

- `src/` — Rust `tokio` + `axum` hub, CLI, state reducer, redaction pipeline, origin guard, and read-only agent adapters.
- `web/` — React + TypeScript + Vite + Three.js (`@react-three/fiber`, `@react-three/drei`, `zustand`) 3D loft UI and Inspector Panel.
- `docs/` — [Setup & User Manual](docs/setup-guide.md) and [Design Specification](docs/design-spec.md).

## Adding an Agent Adapter

New adapters should emit canonical `AgentEvent` records into the shared state reducer without requiring agent-specific logic in the 3D client:

- Prefer read-only log tailing (`src/watch.rs`, `src/tail.rs`, `src/follow.rs`) when the agent already writes local session logs; otherwise use lightweight non-blocking hooks or `POST /api/v1/events`.
- **Privacy boundary:** Never emit raw file contents, full prompts, search patterns, command arguments, or unredacted secrets over HTTP/WebSockets or in logs. Summarize shell commands through `src/command_summary.rs` and let every user-facing string pass through `src/redact.rs`.
- Include unit tests covering log parsing, activity state classification, approval detection (if supported), and sub-agent linking.
- Document the setup and any known limitations in `README.md`, `docs/setup-guide.md`, and `docs/design-spec.md`.

## Security Invariants

Changes to networking, authentication, or event ingestion must preserve these defaults:

- `deskloft hub` binds strictly to `127.0.0.1` by default; non-loopback `--lan` requires a bearer token.
- Tokens are passed via `Authorization: Bearer` headers or WebSocket subprotocol (`deskloft.token.<hex>`), never in URLs.
- Host and Origin validation applies to every HTTP and WebSocket route.
- Request bodies and session counts remain bounded.

## Pull Request Guidelines

- Branch from `main` and keep PRs small and single-concern.
- Use [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `docs:`, `test:`, `refactor:`, `chore:`).
- Keep files focused and functions concise; avoid unrelated refactors in the same PR.
- Update `README.md`, `docs/setup-guide.md`, and `docs/design-spec.md` in the same PR whenever user-visible behavior, CLI flags, or supported agents change.
- A maintainer's agent gets a [`jas`](https://github.com/jasonli0226/jas-agent) review verdict for every PR that is not docs-only (see [`.agents/skills/jas-pr-review/SKILL.md`](.agents/skills/jas-pr-review/SKILL.md)). PRs are squash-merged into `main` once that review passes (`PASS`, or `PASS_WITH_ISSUES` with its issues filed) and the checks pass. A docs-only PR (only `README.md` and `docs/`) skips the review.
- You do not need `jas` installed to contribute. If the reviewer's machine does not have `jas`, the PR gets no verdict and waits until the review can run.

## License

By contributing to DeskLoft, you agree that your contributions will be licensed under the [MIT License](LICENSE).
