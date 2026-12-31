import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentSession } from "../types.ts";
import { announceApprovals } from "./approvalAnnouncements.ts";

function asking(sessionId: string, since: string): AgentSession {
  return {
    sessionId,
    hostId: "host",
    agentKind: "claude-code",
    displayName: "Claude Code",
    controlMode: "readonly",
    workspacePath: `~/projects/${sessionId}`,
    state: "waiting_approval",
    activeTool: "Bash",
    activeTarget: "git push",
    startedAt: since,
    lastEventAt: since,
    metrics: { toolCalls: 0, errors: 0, activeSubagents: 0 },
    recentActivity: [
      { eventId: since, state: "waiting_approval", timestamp: since },
    ] as unknown as AgentSession["recentActivity"],
  };
}

const T1 = "2026-12-30T00:00:01Z";
const T2 = "2026-12-30T00:00:02Z";

test("announces each approval once, also while others wait", () => {
  const first = announceApprovals([asking("infra", T1)], new Set());
  assert.equal(first.text, "Claude Code · infra needs approval: Bash git push.");
  // A heartbeat moves the last event on.
  const heartbeat = { ...asking("infra", T1), lastEventAt: T2 };
  assert.equal(announceApprovals([heartbeat], first.known).text, null);
  const second = announceApprovals([asking("infra", T1), asking("web", T2)], first.known);
  assert.equal(second.text, "Claude Code · web needs approval: Bash git push.");
});

test("announces an agent that asks again", () => {
  const first = announceApprovals([asking("infra", T1)], new Set());
  const answered = announceApprovals([], first.known);
  assert.equal(answered.text, null);
  assert.match(announceApprovals([asking("infra", T2)], first.known).text ?? "", /^Claude Code · infra/);
});
