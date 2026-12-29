import assert from "node:assert/strict";
import { beforeEach, mock, test } from "node:test";
import { ALERT_GRACE_MS, createAttentionTracker } from "../src/alerts/attention.ts";
import { isSessionMuted, setSessionMuted } from "../src/alerts/mutedSessions.ts";
import { cameraSelectionKey } from "../src/control/selection.ts";
import { computeLoftLayout, type DeskSlots, type LoftLayout } from "../src/scene/layout.ts";
import { MAX_DESKS } from "../src/scene/room.ts";
import { useLabStore } from "../src/store.ts";
import type { ActivityState, AgentSession } from "../src/types.ts";

function session(
  sessionId: string,
  state: ActivityState,
  terminalId?: string
): AgentSession {
  return {
    sessionId,
    hostId: "host",
    agentKind: "claude-code",
    displayName: sessionId,
    controlMode: terminalId ? "tmux" : "readonly",
    workspacePath: "~/p",
    state,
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

/** Lays out the store after every message, carrying the slots over as App does. */
function loft(showOffline: boolean) {
  let slots: DeskSlots = new Map();
  return (): LoftLayout => {
    const sessions = Object.values(store().sessions).sort((a, b) =>
      a.sessionId.localeCompare(b.sessionId)
    );
    const layout = computeLoftLayout(sessions, showOffline, slots);
    slots = layout.slots;
    return layout;
  };
}

const deskOf = (layout: LoftLayout, id: string) =>
  layout.primaryDesks.find((d) => d.session.sessionId === id);

beforeEach(() => {
  snapshot();
  store().selectSession(null);
  for (const id of ["launch:t1", "s1", "s2", "other"]) setSessionMuted(id, false);
});

for (const showOffline of [false, true]) {
  for (const others of [[], ["a", "b"]]) {
    test(`a linking desk stays put (offline ${showOffline}, ${others.length} others)`, () => {
      const layOut = loft(showOffline);
      snapshot(session("launch:t1", "idle", "t1"));
      layOut();
      for (const id of others) upsert(session(id, "coding"));
      const before = layOut();
      const desk = deskOf(before, "launch:t1");
      assert.ok(desk);

      for (const step of [
        () => upsert(session("s1", "coding", "t1")),
        () => remove("launch:t1"),
      ]) {
        step();
        const after = layOut();
        assert.equal(after.primaryDesks.length, before.primaryDesks.length);
        assert.deepEqual(deskOf(after, "s1")?.position, desk.position);
        assert.equal(deskOf(after, "s1")?.key, desk.key);
        assert.deepEqual(after.room, before.room);
      }
    });
  }
}

test("a launch desk is not seated next to the session that has its terminal", () => {
  const sessions = [session("launch:t1", "idle", "t1"), session("s1", "coding", "t1")];
  const layout = computeLoftLayout(sessions, false);
  assert.deepEqual(layout.primaryDesks.map((d) => d.session.sessionId), ["s1"]);
});

test("with all desks taken, linking costs no bystander its desk", () => {
  const layOut = loft(false);
  const workers = Array.from({ length: MAX_DESKS - 2 }, (_, i) => session(`w${i}`, "coding"));
  snapshot(session("launch:t1", "idle", "t1"), ...workers, session("zz-idle", "idle"));
  const before = layOut();
  upsert(session("s1", "coding", "t1"));
  const linked = layOut();
  assert.ok(deskOf(linked, "zz-idle"));
  assert.ok(deskOf(linked, "s1"));
  assert.equal(linked.withoutDesk.length, before.withoutDesk.length);
});

test("after /clear the new session keeps the desk and the ended one takes a free slot", () => {
  const layOut = loft(true);
  snapshot(session("s1", "idle", "t1"), session("other", "coding"));
  const desk = deskOf(layOut(), "s1");
  assert.ok(desk);
  for (const step of [
    () => upsert(session("s2", "coding", "t1")),
    () => upsert(session("s1", "offline")),
  ]) {
    step();
    const after = layOut();
    assert.deepEqual(deskOf(after, "s2")?.position, desk.position);
    assert.equal(deskOf(after, "s2")?.key, desk.key);
    assert.notDeepEqual(deskOf(after, "s1")?.position, desk.position);
  }
});

test("the camera key stays with the terminal and changes with a selection by hand", () => {
  snapshot(session("launch:t1", "idle", "t1"), session("other", "idle"));
  store().selectSession("launch:t1");
  const key = cameraSelectionKey(store());
  upsert(session("s1", "coding", "t1"));
  remove("launch:t1");
  assert.equal(cameraSelectionKey(store()), key);
  store().selectSession("other");
  assert.equal(cameraSelectionKey(store()), "other");
});

test("mute and idle override follow the terminal, and only that agent", () => {
  snapshot(session("launch:t1", "idle", "t1"), session("other", "idle"));
  setSessionMuted("launch:t1", true);
  store().setIdleOverride("launch:t1", "coffee");

  upsert(session("s1", "coding", "t1"));
  remove("launch:t1");
  upsert(session("s2", "idle", "t1"));
  upsert(session("s1", "offline"));

  assert.equal(isSessionMuted("s2"), true);
  assert.equal(isSessionMuted("s1"), false);
  assert.equal(isSessionMuted("launch:t1"), false);
  assert.equal(isSessionMuted("other"), false);
  assert.deepEqual(store().idleOverrides, { s2: "coffee" });
});

test("mute and idle override follow the terminal across a new snapshot", () => {
  snapshot(session("s1", "idle", "t1"));
  setSessionMuted("s1", true);
  store().setIdleOverride("s1", "coffee");
  snapshot(session("s1", "offline"), session("s2", "idle", "t1"));
  assert.equal(isSessionMuted("s2"), true);
  assert.equal(isSessionMuted("s1"), false);
  assert.deepEqual(store().idleOverrides, { s2: "coffee" });
});

test("an unmuted terminal does not inherit an old mute of the session it moves to", () => {
  snapshot(session("s1", "idle", "t1"));
  setSessionMuted("s2", true);
  upsert(session("s2", "idle", "t1"));
  assert.equal(isSessionMuted("s2"), false);
});

test("a released terminal does not mute its new launch desk", () => {
  snapshot(session("s1", "idle", "t1"));
  setSessionMuted("s1", true);
  upsert(session("s1", "idle"));
  upsert(session("launch:t1", "idle", "t1"));
  assert.equal(isSessionMuted("launch:t1"), false);
  assert.equal(isSessionMuted("s1"), true);
});

test("an approval as first linked event alerts once, or not at all when muted", () => {
  for (const muted of [false, true]) {
    mock.timers.reset();
    mock.timers.enable({ apis: ["setTimeout"] });
    snapshot(session("launch:t1", "idle", "t1"));
    setSessionMuted("launch:t1", muted);
    let alerts = 0;
    const tracker = createAttentionTracker({
      onAlert: () => (alerts += 1),
      onResolved: () => {},
      isMuted: isSessionMuted,
    });
    tracker.update(store().sessions);
    const unsubscribe = useLabStore.subscribe((s) => tracker.update(s.sessions));
    upsert(session("s1", "waiting_approval", "t1"));
    remove("launch:t1");
    mock.timers.tick(ALERT_GRACE_MS);
    unsubscribe();
    assert.equal(alerts, muted ? 0 : 1);
    setSessionMuted("s1", false);
  }
  mock.timers.reset();
});
