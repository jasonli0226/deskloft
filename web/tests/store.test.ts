import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { useLabStore } from "../src/store.ts";
import type { AgentSession } from "../src/types.ts";

function session(sessionId: string, terminalId?: string): AgentSession {
  return {
    sessionId,
    hostId: "host",
    agentKind: "claude-code",
    displayName: sessionId,
    controlMode: terminalId ? "tmux" : "readonly",
    workspacePath: "~/p",
    state: "idle",
    startedAt: "2026-12-30T00:00:00Z",
    lastEventAt: "2026-12-30T00:00:00Z",
    metrics: { toolCalls: 0, errors: 0, activeSubagents: 0 },
    recentActivity: [],
    ...(terminalId ? { terminalId, terminalStatus: "running" as const } : {}),
  };
}

const store = () => useLabStore.getState();
const upsert = (s: AgentSession) => store().applyMessage({ kind: "session_upsert", session: s });
const remove = (id: string) =>
  store().applyMessage({ kind: "session_removed", session_id: id });
const snapshot = (...sessions: AgentSession[]) =>
  store().applyMessage({ kind: "snapshot", sessions, demo_mode: false });
const selected = () => store().selectedSessionId;

beforeEach(() => {
  snapshot();
  store().selectSession(null);
});

test("selection follows a desk that links to telemetry", () => {
  upsert(session("launch:t1", "t1"));
  store().selectSession("launch:t1");
  upsert(session("s1", "t1"));
  assert.equal(selected(), "s1");
  remove("launch:t1");
  assert.equal(selected(), "s1");
});

test("selection moves with the link after /clear", () => {
  snapshot(session("s1", "t1"));
  store().selectSession("s1");
  upsert(session("s2", "t1"));
  upsert(session("s1"));
  assert.equal(selected(), "s2");
});

test("selection moves when the old session loses the link first", () => {
  snapshot(session("s1", "t1"));
  store().selectSession("s1");
  upsert(session("s1"));
  assert.equal(selected(), "s1");
  upsert(session("s2", "t1"));
  assert.equal(selected(), "s2");
});

test("selection moves with the link across a new snapshot", () => {
  snapshot(session("s1", "t1"));
  store().selectSession("s1");
  snapshot(session("s1"), session("s2", "t1"));
  assert.equal(selected(), "s2");
});

test("a snapshot with both desks of a terminal selects the reported session", () => {
  snapshot(session("launch:t1", "t1"));
  store().selectSession("launch:t1");
  snapshot(session("launch:t1", "t1"), session("s1", "t1"));
  assert.equal(selected(), "s1");
});

test("a desk that gains a terminal while selected takes the selection along", () => {
  snapshot(session("s1"));
  store().selectSession("s1");
  upsert(session("s1", "t1"));
  upsert(session("s2", "t1"));
  assert.equal(selected(), "s2");
});

test("selecting another desk by hand ends the following", () => {
  snapshot(session("s1", "t1"), session("other"));
  store().selectSession("s1");
  store().selectSession("other");
  upsert(session("s2", "t1"));
  assert.equal(selected(), "other");
});

test("removing the selected desk of a removed terminal clears the selection", () => {
  snapshot(session("launch:t1", "t1"));
  store().selectSession("launch:t1");
  remove("launch:t1");
  assert.equal(selected(), null);
});

test("selectTerminal selects a desk that is there", () => {
  snapshot(session("s1", "t1"));
  store().selectTerminal("t1");
  assert.equal(selected(), "s1");
});

test("selectTerminal waits for the desk", () => {
  snapshot(session("other"));
  store().selectSession("other");
  store().selectTerminal("t1");
  assert.equal(selected(), "other");
  upsert(session("other"));
  upsert(session("launch:t1", "t1"));
  assert.equal(selected(), "launch:t1");
  upsert(session("s1", "t1"));
  assert.equal(selected(), "s1");
});

test("selecting something else or closing the Inspector cancels the waiting", () => {
  snapshot(session("other"));
  for (const choice of ["other", null]) {
    store().selectTerminal("t1");
    store().selectSession(choice);
    upsert(session("launch:t1", "t1"));
    assert.equal(selected(), choice);
    remove("launch:t1");
  }
});

/** The hub's messages when the session of t1 is resumed in the agent of t2. */
function resumeInOtherTerminal(afterEach: () => void) {
  for (const step of [
    () => upsert(session("s1", "t2")),
    () => remove("launch:t2"),
    () => upsert(session("launch:t1", "t1")),
  ]) {
    step();
    afterEach();
  }
}
const shownTerminal = () => store().sessions[selected() ?? ""]?.terminalId;

test("the selection never changes to another agent that resumes the session", () => {
  snapshot(session("s1", "t1"), session("launch:t2", "t2"));
  store().selectSession("s1");
  resumeInOtherTerminal(() => {
    assert.notEqual(shownTerminal(), "t2");
    assert.notEqual(store().selectedTerminalId, "t2");
  });
  assert.equal(selected(), "launch:t1");
  assert.equal(store().selectedTerminalId, "t1");
  assert.equal(store().awaitedTerminalId, null);
});

test("a desk that the user chooses meanwhile is not left for the old terminal", () => {
  snapshot(session("s1", "t1"), session("launch:t2", "t2"), session("other"));
  store().selectSession("s1");
  upsert(session("s1", "t2"));
  assert.equal(selected(), null);
  store().selectSession("other");
  upsert(session("launch:t1", "t1"));
  assert.equal(selected(), "other");
});

test("a newer launch stays awaited when the selected session changes its terminal", () => {
  snapshot(session("s1", "t1"), session("launch:t2", "t2"));
  store().selectSession("s1");
  store().selectTerminal("t3");
  resumeInOtherTerminal(() => assert.notEqual(shownTerminal(), "t2"));
  upsert(session("launch:t3", "t3"));
  assert.equal(selected(), "launch:t3");
});

test("a snapshot does not move the selection to another terminal either", () => {
  snapshot(session("s1", "t1"), session("launch:t2", "t2"));
  store().selectSession("s1");
  snapshot(session("s1", "t2"), session("launch:t1", "t1"));
  assert.equal(selected(), "launch:t1");
});

test("the loft is as old as the lost connection, not as the last attempt", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1000 });
  store().setConnected(false);
  assert.equal(store().lostAt, null, "there was no connection yet");

  store().setConnected(true);
  assert.equal(store().lostAt, null);
  t.mock.timers.setTime(5000);
  store().setConnected(false);
  t.mock.timers.setTime(9000);
  store().setConnected(false);
  assert.equal(store().lostAt, 5000);

  store().setConnected(true);
  assert.equal(store().lostAt, null);
});

test("opening a session brings back a hidden HUD, but selecting it does not", () => {
  snapshot(session("s1"), session("s2"));
  store().toggleHud();
  store().selectSession("s1");
  assert.equal(store().hudVisible, false);
  store().openSession("s2");
  assert.equal(selected(), "s2");
  assert.equal(store().hudVisible, true);
});
