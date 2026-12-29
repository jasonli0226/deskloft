import assert from "node:assert/strict";
import test from "node:test";
import type { AgentSession } from "../types.ts";
import { cameraFocusForTarget, computeLoftLayout } from "./layout.ts";
import { BASE_ROOM, MAX_DESKS, MAX_PODS_PER_DESK, subagentPodPosition } from "./room.ts";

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

const deskIds = (layout: ReturnType<typeof computeLoftLayout>) =>
  layout.primaryDesks.map((d) => d.session.sessionId);

function makeSessions(count: number, overrides: Partial<AgentSession> = {}): AgentSession[] {
  return Array.from({ length: count }, (_, i) =>
    makeSession({ sessionId: `s-${String(i).padStart(2, "0")}`, ...overrides })
  );
}

test("agents beyond the limit are listed, and none is lost", () => {
  const sessions = makeSessions(25);
  const layout = computeLoftLayout(sessions, false);
  assert.equal(layout.primaryDesks.length, MAX_DESKS);
  const all = [...deskIds(layout), ...layout.withoutDesk.map((a) => a.session.sessionId)];
  assert.deepEqual(all.sort(), sessions.map((s) => s.sessionId));
});

test("an agent that needs approval takes the desk of an idle one, and nobody else moves", () => {
  const sessions = makeSessions(20);
  const before = computeLoftLayout(sessions, false);
  const idleId = deskIds(before)[2];
  const urgentId = before.withoutDesk[0].session.sessionId;
  const after = computeLoftLayout(
    sessions.map((s) => {
      if (s.sessionId === urgentId) return { ...s, state: "waiting_approval" };
      return s.sessionId === idleId ? { ...s, state: "idle" } : s;
    }),
    false,
    before.slots
  );
  assert.equal(after.slots.get(urgentId), before.slots.get(idleId));
  for (const [id, slot] of after.slots) {
    if (id !== urgentId && before.slots.has(id)) assert.equal(slot, before.slots.get(id));
  }
});

test("an urgent sub-agent earns its parent a desk", () => {
  const sessions = [
    ...makeSessions(20),
    makeSession({ sessionId: "z-parent", state: "idle" }),
    makeSession({ sessionId: "z-child", parentSessionId: "z-parent", state: "waiting_approval" }),
  ];
  const layout = computeLoftLayout(sessions, false);
  assert.ok(deskIds(layout).includes("z-parent"));
  assert.ok(layout.subagentPods.some((p) => p.session.sessionId === "z-child"));
});

test("working agents keep their desk when others join or leave", () => {
  const first = computeLoftLayout(makeSessions(3), false);
  const joined = computeLoftLayout(
    [makeSession({ sessionId: "a-new" }), ...makeSessions(3)],
    false,
    first.slots
  );
  for (const [id, slot] of first.slots) assert.equal(joined.slots.get(id), slot);
  assert.equal(joined.slots.get("a-new"), 3);

  const left = computeLoftLayout(makeSessions(3).slice(1), false, first.slots);
  assert.equal(left.slots.get("s-02"), 2);
});

test("idle agents move up when others leave, so that the room can shrink", () => {
  const first = computeLoftLayout(makeSessions(8), false);
  const rest = makeSessions(8, { state: "idle" }).slice(6);
  const layout = computeLoftLayout(rest, false, first.slots);
  assert.deepEqual([...layout.slots.values()].sort(), [0, 1]);
  assert.deepEqual(layout.room, BASE_ROOM);
});

test("sub-agents that do not fit are counted, but never an urgent one", () => {
  const children = makeSessions(9, { parentSessionId: "parent" });
  children[8] = { ...children[8], state: "waiting_approval" };
  const layout = computeLoftLayout([makeSession({ sessionId: "parent" }), ...children], false);
  assert.equal(layout.subagentPods.length, MAX_PODS_PER_DESK);
  assert.ok(layout.subagentPods.some((p) => p.session.sessionId === children[8].sessionId));
  assert.equal(layout.primaryDesks[0].withoutPod.length, 3);
});

test("a sub-agent of a sub-agent sits at the desk of the main agent", () => {
  const layout = computeLoftLayout(
    [
      makeSession({ sessionId: "main" }),
      makeSession({ sessionId: "child", parentSessionId: "main" }),
      makeSession({ sessionId: "grandchild", parentSessionId: "child" }),
    ],
    false
  );
  assert.deepEqual(deskIds(layout), ["main"]);
  assert.deepEqual(layout.subagentPods.map((p) => p.session.sessionId), ["child", "grandchild"]);
});

test("sub-agents of an agent without a desk stay reachable", () => {
  const layout = computeLoftLayout(
    [
      ...makeSessions(MAX_DESKS),
      makeSession({ sessionId: "z-parent", state: "idle" }),
      makeSession({ sessionId: "z-child", parentSessionId: "z-parent", state: "idle" }),
    ],
    false
  );
  assert.deepEqual(
    layout.withoutDesk.map((a) => [a.session.sessionId, a.subagents.map((s) => s.sessionId)]),
    [["z-parent", ["z-child"]]]
  );
});

test("offline desks with a terminal stay visible", () => {
  const sessions = [
    makeSession({ sessionId: "kept", state: "offline", terminalId: "t1" }),
    makeSession({ sessionId: "kept:a1", parentSessionId: "kept", state: "offline" }),
    makeSession({ sessionId: "gone", state: "offline" }),
  ];

  const layout = computeLoftLayout(sessions, false);
  assert.deepEqual(deskIds(layout), ["kept"]);
  assert.equal(layout.subagentPods.length, 0);
  assert.equal(layout.hiddenOfflineCount, 2);
});
