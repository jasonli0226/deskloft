import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  attentionQueue,
  countWorking,
  describeApprovals,
  describeErrors,
  nextInQueue,
  pageTitle,
} from "./attentionQueue.ts";
import type { ActivityState, AgentSession } from "./types.ts";

const at = (minute: number) => `2026-12-30T00:${String(minute).padStart(2, "0")}:00Z`;

function session(sessionId: string, state: ActivityState, since = 0, lastEvent = since) {
  return {
    sessionId,
    hostId: "host",
    agentKind: "claude-code",
    displayName: sessionId,
    controlMode: "readonly",
    workspacePath: "~/p",
    state,
    startedAt: at(0),
    lastEventAt: at(lastEvent),
    metrics: { toolCalls: 0, errors: 0, activeSubagents: 0 },
    recentActivity: [{ timestamp: at(since), state }],
  } as AgentSession;
}

const ids = (sessions: AgentSession[]) => sessions.map((s) => s.sessionId);

test("approvals come before errors, and the longest wait first", () => {
  const { approvals, errors } = attentionQueue([
    session("a-error", "error", 1),
    session("b-short", "waiting_approval", 9),
    session("c-long", "waiting_approval", 5),
    session("d-coding", "coding", 1),
  ]);
  assert.deepEqual(ids(approvals), ["c-long", "b-short"]);
  assert.deepEqual(ids(errors), ["a-error"]);
});

test("an agent that may be gone comes after the others that wait", () => {
  const gone = session("gone", "waiting_approval", 1);
  gone.approval = { since: at(1), unconfirmed: true };
  const { approvals } = attentionQueue([gone, session("waits", "waiting_approval", 9)]);
  assert.deepEqual(ids(approvals), ["waits", "gone"]);
});

test("later events of a waiting agent do not shorten its wait", () => {
  const { approvals } = attentionQueue([
    session("newer", "waiting_approval", 5),
    session("older", "waiting_approval", 2, 30),
  ]);
  assert.deepEqual(ids(approvals), ["older", "newer"]);
});

test("the request that waits tells the start of the wait", () => {
  const parallel = {
    ...session("parallel", "waiting_approval", 20),
    approval: { since: at(1) },
  };
  const { approvals } = attentionQueue([session("other", "waiting_approval", 5), parallel]);
  assert.deepEqual(ids(approvals), ["parallel", "other"]);
});

test("the next agent follows the selected one and starts again after the last", () => {
  const queue = ["one", "two", "three"].map((id) => session(id, "waiting_approval"));
  assert.equal(nextInQueue(queue, null), "one");
  assert.equal(nextInQueue(queue, "not in the queue"), "one");
  assert.equal(nextInQueue(queue, "one"), "two");
  assert.equal(nextInQueue(queue, "three"), "one");
  assert.equal(nextInQueue([], "one"), null);
});

test("blocked, failed, idle and offline agents are not working", () => {
  const states: ActivityState[] = [
    "waiting_approval",
    "error",
    "idle",
    "offline",
    "thinking",
    "reading",
    "coding",
    "terminal",
    "browsing",
  ];
  assert.equal(countWorking(states.map((state) => session(state, state))), 5);
});

test("labels use the singular for one agent", () => {
  assert.equal(describeApprovals(1), "1 needs approval");
  assert.equal(describeApprovals(2), "2 need approval");
  assert.equal(describeErrors(1), "1 error");
  assert.equal(describeErrors(3), "3 errors");
});

test("the tab title starts with what the user must know", () => {
  const plain = pageTitle(0, false);
  const page = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.ok(page.includes(`<title>${plain}</title>`), "same title before the page has loaded");
  assert.equal(pageTitle(2, false), `(2) ${plain}`);
  assert.equal(pageTitle(2, true), `Hub lost · ${plain}`);
});
