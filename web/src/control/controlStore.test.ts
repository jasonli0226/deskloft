import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

const stored = new Map<string, string>();
Object.assign(globalThis, {
  window: {
    sessionStorage: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
      removeItem: (key: string) => stored.delete(key),
    },
  },
});
const { attachCommandOf, useControlStore } = await import("./controlStore.ts");

interface Call {
  token: string | null;
  answer: (status: number, body?: unknown) => void;
}
let calls: Call[] = [];
globalThis.fetch = (_url, init) =>
  new Promise((resolve) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const token = headers.Authorization?.replace("Bearer ", "") ?? null;
    calls.push({
      token,
      answer: (status, body = {}) => resolve(new Response(JSON.stringify(body), { status })),
    });
  });

const terminal = { terminalId: "t1", attachCommand: "tmux attach" };
const READY = { tmux: true, agents: [], recentFolders: [], terminals: [terminal] };
const state = () => useControlStore.getState();

beforeEach(() => {
  calls = [];
  stored.clear();
  useControlStore.setState({ status: null, access: null, checking: false });
});

test("a late answer for an older token does not count", async () => {
  const first = state().submitToken("old-token");
  const second = state().submitToken("new-token");
  assert.deepEqual(calls.map((call) => call.token), ["old-token", "new-token"]);
  calls[1].answer(200, READY);
  assert.equal((await second).kind, "ready");
  calls[0].answer(401);
  // Whoever asked first gets the answer that counts.
  assert.equal((await first).kind, "ready");
  assert.equal(state().status?.kind, "ready");
  assert.equal(state().checking, false);
});

test("a late ready answer does not undo a refused token", async () => {
  const first = state().submitToken("old-token");
  const second = state().submitToken("new-token");
  calls[0].answer(200, READY);
  await new Promise((resolve) => setTimeout(resolve));
  assert.equal(state().status, null);
  assert.equal(state().checking, true);
  calls[1].answer(401);
  await Promise.all([first, second]);
  assert.equal(state().status?.kind, "unauthorized");
  assert.equal(state().access, null);
});

test("access stays while the hub is unreachable, and ends when it refuses", async () => {
  const ask = async (status: number, body?: unknown) => {
    const asked = state().refresh();
    calls[calls.length - 1].answer(status, body);
    await asked;
  };
  await ask(200, READY);
  assert.equal(attachCommandOf(state().access, "t1"), "tmux attach");
  assert.equal(attachCommandOf(state().access, "t2"), null);
  await ask(502);
  assert.equal(state().status?.kind, "unreachable");
  assert.ok(state().access);
  await ask(401);
  assert.equal(state().access, null);
  await ask(200, READY);
  await ask(404);
  assert.equal(state().access, null);
});

test("a new token ends the access of the previous one at once", async () => {
  const asked = state().refresh();
  calls[0].answer(200, READY);
  await asked;
  void state().submitToken("other-token");
  assert.equal(state().access, null);
});

test("an empty token is no token", async () => {
  stored.set("deskloft.controlToken", "kept-token");
  void state().submitToken("  ");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].token, "kept-token");
  void state().submitToken(" new-token\n");
  assert.equal(calls[1].token, "new-token");
});

test("asks again for an attach command that is not known yet", async () => {
  const failed = state().findAttachCommand("t1");
  calls[0].answer(502);
  assert.equal(await failed, null);
  const found = state().findAttachCommand("t1");
  calls[1].answer(200, READY);
  assert.equal(await found, "tmux attach");
  assert.equal(await state().findAttachCommand("t1"), "tmux attach");
  assert.equal(calls.length, 2);
});
