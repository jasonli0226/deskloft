import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentSession } from "../types.ts";
import { describeDeskLabel, fullName, taskOf, titleOf } from "./deskLabelModel.ts";

function session(overrides: Partial<AgentSession> = {}): AgentSession {
  return {
    sessionId: "s1",
    hostId: "host",
    agentKind: "claude-code",
    displayName: "Claude Code",
    controlMode: "readonly",
    workspacePath: "~/projects/infra",
    gitBranch: "main",
    taskName: "Fix login",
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

const helper = session({
  parentSessionId: "s0",
  displayName: "general-purpose",
  taskName: "Find the bug",
});

test("names the agent and its project", () => {
  assert.equal(titleOf(session()), "Claude Code · infra");
  assert.equal(titleOf(session({ workspacePath: "~/projects/infra/" })), "Claude Code · infra");
  assert.equal(titleOf(session({ workspacePath: "/" })), "Claude Code");
  assert.equal(titleOf(session({ displayName: "jas (reviewer)" })), "jas (reviewer) · infra");
  // The display name of a sub-agent is its type.
  assert.equal(titleOf(helper), "Claude Code · infra");
});

test("names the task, or else the branch or the type of the sub-agent", () => {
  assert.equal(taskOf(session()), "Fix login");
  assert.equal(taskOf(session({ taskName: undefined })), "main");
  assert.equal(taskOf(session({ taskName: undefined, gitBranch: undefined })), null);
  assert.equal(taskOf(helper), "Find the bug");
  assert.equal(taskOf({ ...helper, taskName: undefined }), "general-purpose");
  // The hub sends `null` for a branch that it does not know.
  const unknown = { taskName: undefined, gitBranch: null } as unknown as Partial<AgentSession>;
  assert.equal(taskOf(session(unknown)), null);
});

test("joins agent, project and task where there is one line", () => {
  assert.equal(fullName(session()), "Claude Code · infra · Fix login");
  assert.equal(fullName(session({ taskName: undefined, gitBranch: undefined })), "Claude Code · infra");
});

const full = { title: "Claude Code · infra", task: "Fix login", activity: "Bash · cargo test" };

test("shows the agent, the project, the task, the state and the tool", () => {
  assert.deepEqual(describeDeskLabel(session(), roomy), { ...full, status: "running" });
  const idle = describeDeskLabel(session({ state: "idle" }), { ...roomy, idleStatus: "napping" });
  assert.deepEqual(idle, { ...full, status: "napping", activity: null });
});

test("a crowded room keeps the whole label only where the user is needed or looks", () => {
  assert.deepEqual(describeDeskLabel(session(), crowded), { ...full, status: null, activity: null });
  for (const [state, status] of [["waiting_approval", "needs approval"], ["error", "error"]] as const) {
    assert.deepEqual(describeDeskLabel(session({ state }), crowded), { ...full, status });
  }
  const approval = { since: "2026-12-30T00:00:00Z", unconfirmed: true };
  const gone = describeDeskLabel(session({ state: "waiting_approval", approval }), crowded);
  assert.deepEqual(gone, { ...full, status: "may need approval" });
  const selected = describeDeskLabel(session(), { selected: true, crowded: true });
  assert.deepEqual(selected, { ...full, status: "running" });
});

test("sub-agents are marked, and show only the task in a crowded room", () => {
  const title = "↳ Claude Code · infra";
  assert.deepEqual(describeDeskLabel(helper, roomy), {
    title,
    task: "Find the bug",
    status: "running",
    activity: null,
  });
  assert.deepEqual(describeDeskLabel(helper, crowded), {
    title: null,
    task: "↳ Find the bug",
    status: null,
    activity: null,
  });
  const asks = describeDeskLabel({ ...helper, state: "waiting_approval" }, crowded);
  assert.deepEqual([asks.title, asks.task, asks.status], [title, "Find the bug", "needs approval"]);
});
