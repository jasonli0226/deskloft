import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import type { AgentSession } from "../types.ts";

const stored = new Map<string, string>();
const storage = {
  getItem: (key: string) => stored.get(key) ?? null,
  setItem: (key: string, value: string) => void stored.set(key, value),
  removeItem: (key: string) => void stored.delete(key),
};
Object.assign(globalThis, {
  window: Object.assign(new EventTarget(), { localStorage: storage, sessionStorage: storage }),
});
const { MIN_LAUNCH_MS, useLaunchStore } = await import("./launchStore.ts");
const { useControlStore } = await import("./controlStore.ts");
const { LAUNCH_LIMIT_MS } = await import("./controlApi.ts");
const { releaseKeys, useKeyHold } = await import("./keyHold.ts");
const { useLabStore } = await import("../store.ts");

interface Request {
  body: unknown;
  answer: (status: number, body?: unknown) => void;
  loseAnswer: () => void;
}
let launches: Request[] = [];
let controlStatus = 200;
const READY = { tmux: true, agents: ["jas"], recentFolders: [], terminals: [] };

globalThis.fetch = (url, init) => {
  if (String(url) === "/api/v1/control") {
    return Promise.resolve(new Response(JSON.stringify(READY), { status: controlStatus }));
  }
  return new Promise((resolve, reject) => {
    const loseAnswer = () => reject(new TypeError("network down"));
    init?.signal?.addEventListener("abort", loseAnswer);
    launches.push({
      loseAnswer,
      body: JSON.parse(String(init?.body)),
      answer: (status, body = {}) => resolve(new Response(JSON.stringify(body), { status })),
    });
  });
};

const dialog = () => useLaunchStore.getState();
const loft = () => useLabStore.getState();
const JAS = { kind: "jas", folder: "~/p" } as const;
const MAY_HAVE_STARTED =
  "The agent may have started anyway. Look for its desk before you try again.";
const STARTED = { terminalId: "t1", attachCommand: "tmux attach" };

/** Lets all promises go on, then the time that a launch takes at least. */
async function settle() {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  mock.timers.tick(MIN_LAUNCH_MS);
  await new Promise((resolve) => setImmediate(resolve));
}

function desk(sessionId: string, terminalId?: string): AgentSession {
  return {
    sessionId,
    hostId: "host",
    agentKind: "jas",
    displayName: sessionId,
    controlMode: "tmux",
    workspacePath: "~/p",
    state: "idle",
    startedAt: "2026-12-30T00:00:00Z",
    lastEventAt: "2026-12-30T00:00:00Z",
    metrics: { toolCalls: 0, errors: 0, activeSubagents: 0 },
    recentActivity: [],
    terminalId,
  };
}

beforeEach(() => {
  mock.timers.enable({ apis: ["setTimeout"] });
  launches = [];
  controlStatus = 200;
  stored.clear();
  useLaunchStore.setState(useLaunchStore.getInitialState());
  useControlStore.setState({ status: null, access: null, checking: false });
  const sessions = [desk("launch:t1", "t1"), desk("a"), desk("b")];
  loft().applyMessage({ kind: "snapshot", sessions, demo_mode: false });
  loft().selectSession(null);
  dialog().open();
});
afterEach(() => {
  releaseKeys();
  mock.timers.reset();
});

test("starts one agent, however often the user asks", async () => {
  void dialog().launch(JAS);
  void dialog().launch(JAS);
  dialog().close();
  dialog().open();
  assert.equal(dialog().isLaunching, true);
  void dialog().launch(JAS);
  assert.deepEqual(launches.map((l) => l.body), [{ agentKind: "jas", workspacePath: "~/p" }]);
  launches[0].answer(201, STARTED);
  await settle();
  assert.equal(launches.length, 1);
});

test("the second click of a double click finds the dialog still there", async () => {
  void dialog().launch(JAS);
  launches[0].answer(201, STARTED);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(dialog().isOpen, true);
  assert.equal(dialog().isLaunching, true);
  await settle();
  assert.equal(dialog().isOpen, false);
});

test("a launch selects its desk, and the keys wait for its terminal", async () => {
  void dialog().launch(JAS);
  launches[0].answer(201, STARTED);
  await settle();
  assert.equal(dialog().isOpen, false);
  assert.equal(dialog().isLaunching, false);
  assert.equal(loft().selectedSessionId, "launch:t1");
  assert.deepEqual(useKeyHold.getState(), { isHeld: true, terminalId: "t1", hasTyped: false });
  assert.equal(dialog().draft, null);
  assert.equal(stored.get("deskloft.launchAgent"), "jas");
  assert.equal(stored.get("deskloft.launchFolder"), "~/p");
});

test("sends and remembers the folder without spaces around it", async () => {
  void dialog().launch({ kind: "jas", folder: "  ~/my repo " });
  assert.deepEqual(launches[0].body, { agentKind: "jas", workspacePath: "~/my repo" });
  assert.equal(dialog().draft?.folder, "~/my repo");
  launches[0].answer(201, STARTED);
  await settle();
  assert.equal(stored.get("deskloft.launchFolder"), "~/my repo");
});

test("a failure keeps the input and shows the message of the hub", async () => {
  void dialog().launch(JAS);
  launches[0].answer(400, { error: "Folder not found." });
  await settle();
  assert.equal(dialog().isOpen, true);
  assert.equal(dialog().isLaunching, false);
  assert.equal(dialog().error, "Folder not found.");
  assert.equal(dialog().isUncertain, false);
  assert.deepEqual(dialog().draft, JAS);
  assert.equal(stored.size, 0);
  assert.equal(loft().selectedSessionId, null);
  assert.equal(useKeyHold.getState().isHeld, false);
  void dialog().launch(JAS);
  assert.equal(dialog().error, null);
  assert.equal(launches.length, 2);
});

test("asks about control again after a failure, because the token may be the reason", async () => {
  controlStatus = 401;
  void dialog().launch(JAS);
  launches[0].answer(401, { error: "The control token is missing or wrong." });
  await settle();
  assert.equal(useControlStore.getState().status?.kind, "unauthorized");
  assert.deepEqual(dialog().draft, JAS);
});

test("closing during a launch does not take the focus from the user", async () => {
  void dialog().launch(JAS);
  dialog().close();
  launches[0].answer(201, STARTED);
  await settle();
  assert.equal(dialog().isLaunching, false);
  assert.equal(loft().selectedSessionId, "launch:t1");
  assert.equal(useKeyHold.getState().isHeld, false);
});

test("closing during a launch keeps what the user chose meanwhile", async () => {
  void dialog().launch(JAS);
  dialog().close();
  loft().selectSession("b");
  launches[0].answer(201, STARTED);
  await settle();
  assert.equal(loft().selectedSessionId, "b");
  assert.equal(useKeyHold.getState().isHeld, false);
});

test("a failure after closing waits until the dialog opens again", async () => {
  void dialog().launch(JAS);
  dialog().close();
  launches[0].answer(400, { error: "Folder not found." });
  await settle();
  assert.equal(dialog().isOpen, false);
  dialog().open();
  assert.equal(dialog().error, "Folder not found.");
  assert.deepEqual(dialog().draft, JAS);
  dialog().close();
  assert.equal(dialog().error, null);
  assert.equal(dialog().draft, null);
});

test("keeps what the user chose while the dialog was open", async () => {
  loft().selectSession("a");
  void dialog().launch(JAS);
  loft().selectSession("b");
  launches[0].answer(201, STARTED);
  await settle();
  assert.equal(loft().selectedSessionId, "b");
  assert.equal(useKeyHold.getState().isHeld, false);
});

test("replaces the selection from before the launch", async () => {
  loft().selectSession("a");
  void dialog().launch(JAS);
  launches[0].answer(201, STARTED);
  await settle();
  assert.equal(loft().selectedSessionId, "launch:t1");
  assert.equal(useKeyHold.getState().terminalId, "t1");
});

test("a key during the launch counts as typing to the agent", async () => {
  void dialog().launch(JAS);
  const press = { key: "f", code: "KeyF", repeat: false };
  window.dispatchEvent(Object.assign(new Event("keydown"), press));
  launches[0].answer(201, STARTED);
  await settle();
  assert.equal(useKeyHold.getState().hasTyped, true);
});

test("a lost answer does not say that the launch failed", async () => {
  void dialog().launch(JAS);
  launches[0].loseAnswer();
  await settle();
  assert.equal(dialog().error, MAY_HAVE_STARTED);
  assert.equal(dialog().isUncertain, true);
  assert.deepEqual(dialog().draft, JAS);
  void dialog().launch(JAS);
  assert.equal(dialog().isUncertain, false);
});

test("a launch without an answer ends, so that the next one can start", async () => {
  void dialog().launch(JAS);
  await settle();
  mock.timers.tick(LAUNCH_LIMIT_MS - MIN_LAUNCH_MS - 1);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(dialog().isLaunching, true);
  mock.timers.tick(1);
  await settle();
  assert.equal(dialog().isLaunching, false);
  assert.equal(dialog().error, MAY_HAVE_STARTED);
  void dialog().launch(JAS);
  assert.equal(launches.length, 2);
});

test("a launch takes longer than two clicks of a double click are apart", () => {
  assert.equal(MIN_LAUNCH_MS, 500);
});
