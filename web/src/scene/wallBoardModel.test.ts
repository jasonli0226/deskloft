import assert from "node:assert/strict";
import test from "node:test";
import type { AgentSession } from "../types.ts";
import { buildWallBoard, MAX_BOARD_ROWS } from "./wallBoardModel.ts";

const NOW = Date.parse("2026-12-29T12:00:00Z");

function minutesAgo(minutes: number): string {
  return new Date(NOW - minutes * 60_000).toISOString();
}

function makeSession(sessionId: string, overrides: Partial<AgentSession> = {}): AgentSession {
  return {
    sessionId,
    hostId: "ubuntu-dev",
    agentKind: "claude-code",
    displayName: sessionId,
    controlMode: "readonly",
    workspacePath: "~/projects/deskloft",
    state: "coding",
    startedAt: minutesAgo(60),
    lastEventAt: minutesAgo(0),
    metrics: { toolCalls: 3, errors: 0, activeSubagents: 0 },
    recentActivity: [],
    ...overrides,
  };
}

const ids = (sessions: AgentSession[]) =>
  buildWallBoard(sessions, NOW).rows.map((row) => row.sessionId);

test("an empty loft or one with only offline agents has nothing to show", () => {
  const empty = { counts: [], rows: [], hiddenCount: 0 };
  assert.deepEqual(buildWallBoard([], NOW), empty);
  assert.deepEqual(buildWallBoard([makeSession("a", { state: "offline" })], NOW), empty);
});

test("orders by urgency and puts the longest wait first", () => {
  const sessions = [
    makeSession("idle", { state: "idle" }),
    makeSession("working"),
    makeSession("waits-1m", { state: "waiting_approval", lastEventAt: minutesAgo(1) }),
    makeSession("waits-9m", { state: "waiting_approval", lastEventAt: minutesAgo(9) }),
  ];
  assert.deepEqual(ids(sessions), ["waits-9m", "waits-1m", "working", "idle"]);
  assert.deepEqual(ids([sessions[0], makeSession("failed", { state: "error" })]), [
    "failed",
    "idle",
  ]);
});

test("working rows keep their order when new events arrive", () => {
  const older = makeSession("older", { startedAt: minutesAgo(50) });
  const newer = makeSession("newer", { startedAt: minutesAgo(10) });
  assert.deepEqual(ids([newer, older]), ["older", "newer"]);
  assert.deepEqual(ids([newer, { ...older, lastEventAt: minutesAgo(5) }]), ["older", "newer"]);
});

test("limits the rows but counts every agent", () => {
  const sessions = Array.from({ length: MAX_BOARD_ROWS + 2 }, (_, i) => makeSession(`s${i}`));
  const board = buildWallBoard(sessions, NOW);
  assert.equal(board.rows.length, MAX_BOARD_ROWS);
  assert.equal(board.hiddenCount, 2);
  assert.deepEqual(board.counts, [{ group: "working", count: MAX_BOARD_ROWS + 2 }]);
});

test("an urgent sub-agent raises its parent instead of getting a row", () => {
  const sessions = [
    makeSession("other"),
    makeSession("parent", { state: "idle", displayName: "Codex" }),
    makeSession("child", { parentSessionId: "parent" }),
    makeSession("grandchild", {
      parentSessionId: "child",
      state: "waiting_approval",
      lastEventAt: minutesAgo(4),
    }),
  ];
  const board = buildWallBoard(sessions, NOW);
  assert.deepEqual(board.rows.map((row) => row.sessionId), ["parent", "other"]);
  assert.equal(board.rows[0].name, "Codex");
  assert.equal(board.rows[0].state, "waiting_approval");
  assert.equal(board.rows[0].trailing, "4m");
  assert.deepEqual(board.counts, [
    { group: "approval", count: 1 },
    { group: "working", count: 1 },
  ]);
});

test("a sub-agent without a live parent gets its own row", () => {
  const sessions = [
    makeSession("gone", { state: "offline" }),
    makeSession("child", { parentSessionId: "gone" }),
    makeSession("orphan", { parentSessionId: "unknown" }),
  ];
  assert.deepEqual(ids(sessions).sort(), ["child", "orphan"]);
});

test("sessions that name each other as parent do not hang the board", () => {
  const sessions = [
    makeSession("a", { parentSessionId: "b" }),
    makeSession("b", { parentSessionId: "a" }),
  ];
  assert.equal(ids(sessions).length, 1);
});

test("shows waiting time for urgent agents and sub-agents for working ones", () => {
  const trailing = (overrides: Partial<AgentSession>) =>
    buildWallBoard([makeSession("a", overrides)], NOW).rows[0].trailing;
  const metrics = { toolCalls: 1, errors: 0, activeSubagents: 2 };

  assert.equal(trailing({ state: "error", lastEventAt: minutesAgo(0.5), metrics }), "<1m");
  assert.equal(trailing({ state: "error", lastEventAt: minutesAgo(-3) }), "<1m");
  assert.equal(trailing({ state: "waiting_approval", lastEventAt: minutesAgo(59) }), "59m");
  assert.equal(trailing({ state: "waiting_approval", lastEventAt: minutesAgo(150) }), "2h");
  assert.equal(trailing({ metrics }), "+2");
  assert.equal(trailing({}), "");
  assert.equal(trailing({ state: "idle", lastEventAt: minutesAgo(9) }), "");
});

test("shows the folder name of the workspace", () => {
  const repo = (workspacePath: string) =>
    buildWallBoard([makeSession("a", { workspacePath })], NOW).rows[0].repo;
  assert.equal(repo("~/projects/deskloft/"), "deskloft");
  assert.equal(repo("deskloft"), "deskloft");
  assert.equal(repo(""), "");
});
