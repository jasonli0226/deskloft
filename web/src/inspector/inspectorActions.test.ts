import assert from "node:assert/strict";
import test from "node:test";
import type { AgentSession } from "../types.ts";
import {
  buildResumeCommand,
  exportFilename,
  formatActivityJson,
  formatActivityMarkdown,
  formatCdCommand,
} from "./inspectorActions.ts";

function makeSession(overrides: Partial<AgentSession> = {}): AgentSession {
  return {
    sessionId: "sess-abc12345",
    hostId: "ubuntu-dev",
    agentKind: "claude-code",
    displayName: "Claude Code",
    controlMode: "readonly",
    workspacePath: "~/projects/deskloft",
    gitBranch: "feat/inspector",
    pid: 4242,
    state: "coding",
    startedAt: "2026-12-29T10:00:00Z",
    lastEventAt: "2026-12-29T10:05:00Z",
    metrics: { toolCalls: 4, errors: 1, activeSubagents: 0 },
    recentActivity: [
      {
        timestamp: "2026-12-29T10:00:05Z",
        state: "reading",
        toolName: "Read",
        target: "src/main.rs",
        description: "Check CLI flags",
      },
      {
        timestamp: "2026-12-29T10:01:00Z",
        state: "terminal",
        toolName: "Bash",
        target: "cargo test",
        detail: "cargo test --offline",
        durationMs: 1800,
        exitCode: 0,
      },
    ],
    ...overrides,
  };
}

test("formatCdCommand preserves tilde expansion and quotes unsafe characters", () => {
  assert.equal(formatCdCommand("~/projects/deskloft"), "cd ~/projects/deskloft");
  assert.equal(formatCdCommand("~"), "cd ~");
  assert.equal(formatCdCommand("~/my projects/app"), "cd ~/'my projects/app'");
  assert.equal(formatCdCommand("/tmp/foo'bar"), "cd '/tmp/foo'\\''bar'");
  assert.equal(formatCdCommand("   "), null);
});

test("buildResumeCommand supports Claude Code and Codex top-level sessions only", () => {
  assert.equal(
    buildResumeCommand(makeSession({ agentKind: "claude-code", sessionId: "abc-123" })),
    "claude --resume abc-123"
  );
  assert.equal(
    buildResumeCommand(
      makeSession({
        agentKind: "claude-code",
        sessionId: "abc-123:sub1",
        parentSessionId: "abc-123",
      })
    ),
    null
  );
  assert.equal(
    buildResumeCommand(makeSession({ agentKind: "codex", sessionId: "thread-99" })),
    "codex resume thread-99"
  );
  assert.equal(
    buildResumeCommand(
      makeSession({
        agentKind: "codex",
        sessionId: "thread-child",
        parentSessionId: "thread-parent",
      })
    ),
    null
  );
  assert.equal(
    buildResumeCommand(makeSession({ agentKind: "codex", sessionId: "id with space" })),
    "codex resume 'id with space'"
  );
  assert.equal(
    buildResumeCommand(makeSession({ agentKind: "antigravity" })),
    null
  );
  assert.equal(buildResumeCommand(makeSession({ agentKind: "pi-agent" })), null);
  assert.equal(buildResumeCommand(makeSession({ agentKind: "jas" })), null);
});

test("buildResumeCommand has no command for desks without a session yet", () => {
  for (const agentKind of ["claude-code", "codex"] as const) {
    const session = makeSession({ agentKind, sessionId: "launch:0f7c1f0e" });
    assert.equal(buildResumeCommand(session), null);
  }
});

test("formatActivityMarkdown renders metadata and newest-first activity lines", () => {
  const md = formatActivityMarkdown(makeSession());
  assert.match(md, /# Claude Code \(Claude Code\)/);
  assert.match(md, /Workspace: `~\/projects\/deskloft`/);
  assert.match(md, /Branch: `feat\/inspector`/);
  assert.match(md, /Tool calls: 4 · Errors: 1/);
  // Newest item (Bash cargo test) appears before Read src/main.rs.
  const bashIdx = md.indexOf("cargo test");
  const readIdx = md.indexOf("src/main.rs");
  assert.ok(bashIdx !== -1 && readIdx !== -1 && bashIdx < readIdx);
  assert.match(md, /exit 0/);
  assert.match(md, /1\.8s/);
  assert.match(md, /Check CLI flags/);
});

test("formatActivityMarkdown includes the reason of an error", () => {
  const recentActivity = [
    { timestamp: "2026-12-29T10:00:00Z", state: "error" as const, errorMessage: "no such file" },
  ];
  assert.match(formatActivityMarkdown(makeSession({ recentActivity })), /Error: no such file/);
});

test("formatActivityJson and exportFilename produce valid JSON and safe filenames", () => {
  const session = makeSession({ displayName: "Claude / Reviewer #2" });
  const raw = formatActivityJson(session, "2026-12-29T10:10:00Z");
  const parsed = JSON.parse(raw);
  assert.equal(parsed.exportedAt, "2026-12-29T10:10:00Z");
  assert.equal(parsed.session.sessionId, "sess-abc12345");
  assert.equal(parsed.recentActivity.length, 2);

  assert.equal(exportFilename(session), "claude-reviewer-2-activity.json");
  assert.equal(exportFilename(makeSession({ displayName: "   " })), "agent-activity.json");
});
