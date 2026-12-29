import assert from "node:assert/strict";
import { beforeEach, mock, test } from "node:test";
import {
  ALERT_GRACE_MS,
  createAttentionTracker,
  describeAlert,
} from "../src/alerts/attention.ts";
import type { ActivityState, AgentSession } from "../src/types.ts";

function session(
  state: ActivityState,
  extra: Partial<AgentSession> = {}
): AgentSession {
  return {
    sessionId: "s1",
    displayName: "Claude Code",
    workspacePath: "~/projects/deskloft",
    state,
    ...extra,
  } as AgentSession;
}

function setup(isMuted?: (sessionId: string) => boolean) {
  const alerts: AgentSession[] = [];
  const resolved: string[] = [];
  const tracker = createAttentionTracker({
    onAlert: (s) => alerts.push(s),
    onResolved: (id) => resolved.push(id),
    isMuted,
  });
  const show = (...list: AgentSession[]) =>
    tracker.update(Object.fromEntries(list.map((s) => [s.sessionId, s])));
  return { alerts, resolved, tracker, show };
}

beforeEach(() => {
  mock.timers.reset();
  mock.timers.enable({ apis: ["setTimeout"] });
});

test("alerts once when a session keeps waiting past the grace period", () => {
  const { alerts, show } = setup();
  show(session("terminal"));
  show(session("waiting_approval"));
  assert.equal(alerts.length, 0);
  mock.timers.tick(ALERT_GRACE_MS);
  show(session("waiting_approval", { activeTarget: "git push" }));
  mock.timers.tick(ALERT_GRACE_MS * 10);
  assert.equal(alerts.length, 1);
});

test("alerts with the latest session details", () => {
  const { alerts, show } = setup();
  show();
  show(session("waiting_approval"));
  show(session("waiting_approval", { activeTarget: "git push" }));
  mock.timers.tick(ALERT_GRACE_MS);
  assert.equal(alerts[0]?.activeTarget, "git push");
});

test("stays quiet when approval is resolved within the grace period", () => {
  const { alerts, resolved, show } = setup();
  show(session("terminal"));
  show(session("waiting_approval"));
  show(session("terminal"));
  mock.timers.tick(ALERT_GRACE_MS);
  assert.equal(alerts.length, 0);
  assert.equal(resolved.length, 0);
});

test("stays quiet for sessions already waiting when the page opens", () => {
  const { alerts, show } = setup();
  show(session("waiting_approval"));
  mock.timers.tick(ALERT_GRACE_MS);
  assert.equal(alerts.length, 0);
});

test("reports resolution, then alerts again for the next approval", () => {
  const { alerts, resolved, show } = setup();
  show(session("terminal"));
  show(session("waiting_approval"));
  mock.timers.tick(ALERT_GRACE_MS);
  show(session("thinking"));
  assert.deepEqual(resolved, ["s1"]);
  show(session("waiting_approval"));
  mock.timers.tick(ALERT_GRACE_MS);
  assert.equal(alerts.length, 2);
});

test("treats a removed session as resolved", () => {
  const { resolved, show } = setup();
  show();
  show(session("waiting_approval"));
  mock.timers.tick(ALERT_GRACE_MS);
  show();
  assert.deepEqual(resolved, ["s1"]);
});

test("does not alert after dispose", () => {
  const { alerts, tracker, show } = setup();
  show();
  show(session("waiting_approval"));
  tracker.dispose();
  mock.timers.tick(ALERT_GRACE_MS);
  assert.equal(alerts.length, 0);
});

test("describes the agent, project and pending action", () => {
  const full = session("waiting_approval", {
    activeTool: "Bash",
    activeTarget: "git push",
  });
  assert.deepEqual(describeAlert(full), {
    title: "Claude Code needs approval",
    body: "deskloft · Bash: git push",
  });
  assert.equal(describeAlert(session("waiting_approval")).body, "deskloft");
});

test("suppresses approval alerts for muted sessions without affecting others", () => {
  const muted = new Set<string>(["s1"]);
  const { alerts, show } = setup((id) => muted.has(id));
  show(
    session("terminal", { sessionId: "s1" }),
    session("terminal", { sessionId: "s2", displayName: "Codex" })
  );
  show(
    session("waiting_approval", { sessionId: "s1" }),
    session("waiting_approval", { sessionId: "s2", displayName: "Codex" })
  );
  mock.timers.tick(ALERT_GRACE_MS);
  assert.deepEqual(
    alerts.map((s) => s.sessionId),
    ["s2"]
  );

  // Unmuting allows subsequent approval transitions to alert again.
  muted.delete("s1");
  show(
    session("terminal", { sessionId: "s1" }),
    session("terminal", { sessionId: "s2", displayName: "Codex" })
  );
  show(
    session("waiting_approval", { sessionId: "s1" }),
    session("terminal", { sessionId: "s2", displayName: "Codex" })
  );
  mock.timers.tick(ALERT_GRACE_MS);
  assert.deepEqual(
    alerts.map((s) => s.sessionId),
    ["s2", "s1"]
  );
});
