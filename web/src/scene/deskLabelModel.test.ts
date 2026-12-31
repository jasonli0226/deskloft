import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentSession } from "../types.ts";
import { describeDeskLabel, projectName } from "./deskLabelModel.ts";

function session(overrides: Partial<AgentSession> = {}): AgentSession {
  return {
    sessionId: "s1",
    hostId: "host",
    agentKind: "claude-code",
    displayName: "Claude Code",
    controlMode: "readonly",
    workspacePath: "~/projects/infra",
    state: "terminal",
    activeTool: "Bash",
    activeTarget: "cargo test",
    startedAt: "2026-12-30T00:00:00Z",
    lastEventAt: "2026-12-30T00:00:00Z",
    metrics: { toolCalls: 0, errors: 0, activeSubagents: 0 },
    recentActivity: [],
    ...overrides,
  };
}

const roomy = { selected: false, crowded: false };
const crowded = { selected: false, crowded: true };

test("names the project, and the agent only without one", () => {
  assert.equal(projectName(session()), "infra");
  assert.equal(projectName(session({ workspacePath: "~/projects/infra/" })), "infra");
  assert.equal(projectName(session({ workspacePath: "/" })), "Claude Code");
});

test("shows the project, the state and the tool", () => {
  assert.deepEqual(describeDeskLabel(session(), roomy), {
    title: "infra",
    status: "running",
    activity: "Bash · cargo test",
  });
  const idle = describeDeskLabel(session({ state: "idle" }), { ...roomy, idleStatus: "napping" });
  assert.deepEqual(idle, { title: "infra", status: "napping", activity: null });
});

test("a crowded room keeps the whole label only where the user is needed or looks", () => {
  assert.deepEqual(describeDeskLabel(session(), crowded), {
    title: "infra",
    status: null,
    activity: null,
  });
  const full = { title: "infra", activity: "Bash · cargo test" };
  for (const [state, status] of [["waiting_approval", "needs approval"], ["error", "error"]] as const) {
    assert.deepEqual(describeDeskLabel(session({ state }), crowded), { ...full, status });
  }
  const approval = { since: "2026-12-30T00:00:00Z", unconfirmed: true };
  const gone = describeDeskLabel(session({ state: "waiting_approval", approval }), crowded);
  assert.deepEqual(gone, { ...full, status: "may need approval" });
  const selected = describeDeskLabel(session(), { selected: true, crowded: true });
  assert.deepEqual(selected, { ...full, status: "running" });
});

test("sub-agents show their own name, because they share the project", () => {
  const helper = session({ parentSessionId: "s0", displayName: "reviewer" });
  assert.deepEqual(describeDeskLabel(helper, roomy), {
    title: "↳ reviewer",
    status: "running",
    activity: null,
  });
  assert.equal(describeDeskLabel(helper, crowded).title, null);
  const asks = describeDeskLabel({ ...helper, state: "waiting_approval" }, crowded);
  assert.deepEqual([asks.title, asks.status], ["↳ reviewer", "needs approval"]);
});
