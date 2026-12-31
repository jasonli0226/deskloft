import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { isSessionMuted, setSessionMuted } from "../src/alerts/mutedSessions.ts";
import { useLabStore } from "../src/store.ts";
import type { ActivityState, AgentSession } from "../src/types.ts";

const MUTED_KEY = "deskloft.mutedSessions";

function session(id: string, state: ActivityState, terminalId?: string): AgentSession {
  return {
    sessionId: id,
    hostId: "host",
    agentKind: "claude-code",
    displayName: id,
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

const stored = new Map<string, string>();
Object.assign(globalThis, {
  window: {
    localStorage: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
    },
  },
});

const { applyMessage } = useLabStore.getState();
const upsert = (s: AgentSession) => applyMessage({ kind: "session_upsert", session: s });
const remove = (id: string) => applyMessage({ kind: "session_removed", session_id: id });
const snapshot = (...sessions: AgentSession[]) =>
  applyMessage({ kind: "snapshot", sessions, demo_mode: false });

const launchDesk = () => session("launch:t1", "idle", "t1");
const linkAgain = (id: string) => {
  upsert(session(id, "coding", "t1"));
  remove("launch:t1");
};

beforeEach(() => {
  snapshot();
  for (const id of ["launch:t1", "s1", "s2"]) setSessionMuted(id, false);
});

function muteLinkedSession() {
  snapshot(session("s1", "coding", "t1"));
  setSessionMuted("s1", true);
}

for (const [name, restart] of [
  ["only the launch desk", () => snapshot(launchDesk())],
  ["the session next to the launch desk", () => snapshot(session("s1", "idle"), launchDesk())],
  [
    "the session, then the launch desk",
    () => {
      snapshot(session("s1", "idle"));
      upsert(launchDesk());
    },
  ],
  [
    "nothing, then the launch desk",
    () => {
      snapshot();
      upsert(launchDesk());
    },
  ],
] as const) {
  test(`case 1: a mute survives a hub restart that first shows ${name}`, () => {
    muteLinkedSession();
    restart();
    linkAgain("s1");
    assert.equal(isSessionMuted("s1"), true);
  });
}

test("case 2: a mute survives a restart without --control, and a later one with it", () => {
  muteLinkedSession();
  snapshot(session("s1", "coding"));
  assert.equal(isSessionMuted("s1"), true);
  upsert(session("s1", "waiting_approval"));
  assert.equal(isSessionMuted("s1"), true);
  snapshot(launchDesk());
  linkAgain("s1");
  assert.equal(isSessionMuted("s1"), true);
});

test("case 3: a mute moves when the old session is updated before the new one", () => {
  muteLinkedSession();
  upsert(session("s1", "offline"));
  upsert(session("s2", "coding", "t1"));
  assert.equal(isSessionMuted("s2"), true);
  assert.equal(isSessionMuted("s1"), false);
});

/** The page knows no sessions yet, as after a reload. The stored mutes are all it has. */
const reopen = (...sessions: AgentSession[]) => {
  snapshot();
  snapshot(...sessions);
};

test("case 4: a session released while the page was closed is not muted", () => {
  snapshot(launchDesk());
  setSessionMuted("launch:t1", true);
  linkAgain("s1");
  assert.equal(isSessionMuted("s1"), true);
  reopen(session("s1", "waiting_approval"), launchDesk());
  assert.equal(isSessionMuted("s1"), false);
  assert.equal(isSessionMuted("launch:t1"), false);
});

test("a mute moves to the session that took the terminal while the page was closed", () => {
  muteLinkedSession();
  reopen(session("s1", "offline"), session("s2", "coding", "t1"));
  assert.equal(isSessionMuted("s2"), true);
  assert.equal(isSessionMuted("s1"), false);
});

test("a live release unmutes at once, before the launch desk is back", () => {
  muteLinkedSession();
  upsert(session("s1", "waiting_approval"));
  assert.equal(isSessionMuted("s1"), false);
});

test("a paused mute does not go to another session", () => {
  muteLinkedSession();
  snapshot(session("s1", "idle"), launchDesk());
  linkAgain("s2");
  assert.equal(isSessionMuted("s2"), false);
  assert.equal(isSessionMuted("s1"), false);
});

test("a session that another terminal resumed does not keep the mute of the old one", () => {
  muteLinkedSession();
  reopen(session("s1", "coding", "t2"), launchDesk());
  assert.equal(isSessionMuted("s1"), false);
});

test("unmuting while the mute is paused is final", () => {
  muteLinkedSession();
  snapshot(session("s1", "idle"), launchDesk());
  setSessionMuted("s1", false);
  linkAgain("s1");
  assert.equal(isSessionMuted("s1"), false);
});

test("muting and unmuting the launch desk decides for a paused mute", () => {
  muteLinkedSession();
  snapshot(launchDesk());
  setSessionMuted("launch:t1", true);
  setSessionMuted("launch:t1", false);
  linkAgain("s1");
  assert.equal(isSessionMuted("s1"), false);
});

/** A second copy of the module, which loads what is stored, as a new page does. */
async function loadedPage(raw: string) {
  stored.set(MUTED_KEY, raw);
  const url = `../src/alerts/mutedSessions.ts?page=${encodeURIComponent(raw)}`;
  return (await import(url)) as typeof import("../src/alerts/mutedSessions.ts");
}
const byId = (...sessions: AgentSession[]) =>
  Object.fromEntries(sessions.map((s) => [s.sessionId, s]));

test("the terminal is stored with the mute as soon as it is set", async () => {
  muteLinkedSession();
  const page = await loadedPage(stored.get(MUTED_KEY) ?? "");
  assert.equal(page.isSessionMuted("s1"), true);
  page.followMutes({}, byId(session("s1", "idle"), launchDesk()));
  assert.equal(page.isSessionMuted("s1"), false);
});

test("a paused mute survives a reload", async () => {
  muteLinkedSession();
  snapshot(launchDesk());
  const page = await loadedPage(stored.get(MUTED_KEY) ?? "");
  assert.equal(page.isSessionMuted("s1"), false);
  page.followMutes(byId(launchDesk()), byId(session("s1", "idle", "t1")));
  assert.equal(page.isSessionMuted("s1"), true);
});

test("mutes of the old format load and learn their terminal", async () => {
  const page = await loadedPage(JSON.stringify(["s1", "plain", "launch:t2"]));
  for (const id of ["s1", "plain", "launch:t2"]) assert.equal(page.isSessionMuted(id), true);
  const linked = byId(session("s1", "idle", "t1"), session("s3", "idle", "t2"));
  page.followMutes({}, linked);
  assert.equal(page.isSessionMuted("s3"), true);
  page.followMutes(linked, byId(session("s1", "idle"), launchDesk(), session("plain", "idle")));
  assert.equal(page.isSessionMuted("s1"), false);
  assert.equal(page.isSessionMuted("plain"), true);
});

test("a mute of the old format survives a link that comes after the launch desk", async () => {
  const page = await loadedPage(JSON.stringify(["s1"]));
  page.followMutes(byId(launchDesk()), byId(session("s1", "idle", "t1")));
  assert.equal(page.isSessionMuted("s1"), true);
});

test("invalid stored mutes are skipped", async () => {
  const good = { sessionId: "ok" };
  const bad = [null, 7, "", {}, { sessionId: "" }, { sessionId: 3 }, [],
    { sessionId: "a", terminalId: 5 }, { sessionId: "b", paused: "yes" }];
  const page = await loadedPage(JSON.stringify([...bad, good]));
  assert.equal(page.isSessionMuted("ok"), true);
  for (const id of ["", "a", "b"]) assert.equal(page.isSessionMuted(id), false);
  for (const raw of ["{", "{}", "null"]) {
    assert.equal((await loadedPage(raw)).isSessionMuted("ok"), false);
  }
});
