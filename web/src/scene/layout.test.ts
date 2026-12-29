import assert from "node:assert/strict";
import test from "node:test";
import type { AgentSession } from "../types.ts";
import {
  cameraFocusForTarget,
  computeLoftLayout,
  subagentPodPosition,
} from "./layout.ts";

function makeSession(overrides: Partial<AgentSession>): AgentSession {
  return {
    sessionId: "s-1",
    hostId: "ubuntu-dev",
    agentKind: "claude-code",
    displayName: "Claude Code",
    controlMode: "readonly",
    workspacePath: "~/projects/deskloft",
    state: "coding",
    startedAt: "2026-12-29T00:00:00Z",
    lastEventAt: "2026-12-29T00:00:10Z",
    metrics: { toolCalls: 3, errors: 0, activeSubagents: 0 },
    recentActivity: [],
    ...overrides,
  };
}

test("provides empty standby desks when no sessions exist", () => {
  const layout = computeLoftLayout([], true);
  assert.equal(layout.primaryDesks.length, 0);
  assert.equal(layout.subagentPods.length, 0);
  assert.equal(layout.emptyDeskPositions.length, 2);
  assert.equal(layout.hiddenOfflineCount, 0);
});

test("filters offline sessions when showOffline is false", () => {
  const sessions = [
    makeSession({ sessionId: "live", state: "coding" }),
    makeSession({ sessionId: "dead", state: "offline" }),
  ];

  const hidden = computeLoftLayout(sessions, false);
  assert.equal(hidden.primaryDesks.length, 1);
  assert.equal(hidden.primaryDesks[0].session.sessionId, "live");
  assert.equal(hidden.hiddenOfflineCount, 1);

  const shown = computeLoftLayout(sessions, true);
  assert.equal(shown.primaryDesks.length, 2);
  assert.equal(shown.hiddenOfflineCount, 0);
});

test("reverts to standby desks when all sessions are offline and hidden", () => {
  const sessions = [
    makeSession({ sessionId: "dead-1", state: "offline" }),
    makeSession({ sessionId: "dead-2", state: "offline" }),
    makeSession({ sessionId: "dead-3", state: "offline" }),
  ];

  const layout = computeLoftLayout(sessions, false);
  assert.equal(layout.primaryDesks.length, 0);
  assert.equal(layout.hiddenOfflineCount, 3);
  assert.equal(layout.emptyDeskPositions.length, 2);
});

test("attaches sub-agents as hot-desk pods linked to their parent desk", () => {
  const sessions = [
    makeSession({ sessionId: "parent-1", displayName: "Claude Code" }),
    makeSession({
      sessionId: "child-1",
      parentSessionId: "parent-1",
      displayName: "Subagent 1",
    }),
    makeSession({
      sessionId: "orphan-1",
      parentSessionId: "missing-parent",
      displayName: "Orphan Helper",
    }),
  ];

  const layout = computeLoftLayout(sessions, true);
  assert.equal(layout.primaryDesks.length, 2);
  assert.equal(layout.subagentPods.length, 1);
  assert.equal(layout.subagentPods[0].session.sessionId, "child-1");
  assert.equal(layout.subagentPods[0].parentSessionId, "parent-1");
  assert.deepEqual(
    layout.subagentPods[0].podPosition,
    subagentPodPosition(layout.primaryDesks[0].position, 0)
  );
});

test("computes front-3/4 focus camera framing around a target point", () => {
  const focus = cameraFocusForTarget([1, 0, -2]);
  assert.deepEqual(focus.position, [3.5, 2.9, 1.9]);
  assert.deepEqual(focus.target, [1, 0.9, -1.9]);
});

test("keeps working sub-agent pods visible while parent is idle in lounge", () => {
  const sessions = [
    makeSession({
      sessionId: "p1",
      displayName: "Claude Code",
      state: "idle",
    }),
    makeSession({
      sessionId: "p1:a1",
      parentSessionId: "p1",
      displayName: "Explore",
      state: "reading",
    }),
    makeSession({
      sessionId: "p1:a2",
      parentSessionId: "p1",
      displayName: "Plan",
      state: "offline",
    }),
  ];

  const layout = computeLoftLayout(sessions, false);
  assert.equal(layout.primaryDesks.length, 1);
  assert.equal(layout.primaryDesks[0].session.state, "idle");
  // Active Explore sub-agent remains anchored to parent's desk; finished Plan pod is hidden
  assert.equal(layout.subagentPods.length, 1);
  assert.equal(layout.subagentPods[0].session.displayName, "Explore");
  assert.equal(layout.subagentPods[0].parentSessionId, "p1");
  assert.equal(layout.hiddenOfflineCount, 1);
});

test("promotes a still-working sub-agent if its parent goes offline while offline is hidden", () => {
  const sessions = [
    makeSession({ sessionId: "p1", state: "offline" }),
    makeSession({
      sessionId: "p1:a1",
      parentSessionId: "p1",
      displayName: "Explore",
      state: "coding",
    }),
  ];

  const layout = computeLoftLayout(sessions, false);
  assert.equal(layout.primaryDesks.length, 1);
  assert.equal(layout.primaryDesks[0].session.sessionId, "p1:a1");
  assert.equal(layout.subagentPods.length, 0);
});
