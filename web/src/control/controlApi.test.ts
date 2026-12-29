import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import {
  controlProtocols,
  fetchControl,
  launchAgent,
  loadControlToken,
  removeTerminal,
  saveControlToken,
} from "./controlApi.ts";

const stored = new Map<string, string>();
let storageBlocked = false;
const storage = {
  getItem: (key: string) => {
    if (storageBlocked) throw new Error("blocked");
    return stored.get(key) ?? null;
  },
  setItem: (key: string, value: string) => {
    if (storageBlocked) throw new Error("blocked");
    stored.set(key, value);
  },
  removeItem: (key: string) => {
    if (storageBlocked) throw new Error("blocked");
    stored.delete(key);
  },
};
Object.assign(globalThis, { window: { sessionStorage: storage } });

let calls: { url: string; init?: RequestInit }[] = [];

function answer(status: number, body?: unknown) {
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    const text = typeof body === "string" ? body : JSON.stringify(body);
    return new Response(status === 204 ? null : text, { status });
  };
}

function failNetwork() {
  globalThis.fetch = async () => {
    throw new Error("network down");
  };
}

beforeEach(() => {
  calls = [];
  stored.clear();
  storageBlocked = false;
});

test("keeps the control token apart from the hub token", () => {
  stored.set("deskloft.token", "hub-token");
  assert.equal(loadControlToken(), null);
  saveControlToken("control-token");
  assert.equal(stored.get("deskloft.controlToken"), "control-token");
  assert.equal(stored.get("deskloft.token"), "hub-token");
  assert.equal(loadControlToken(), "control-token");
});

test("keeps the token in memory when storage is blocked", () => {
  storageBlocked = true;
  saveControlToken("in-memory");
  assert.equal(loadControlToken(), "in-memory");
});

test("an empty token removes the stored one", () => {
  saveControlToken("control-token");
  saveControlToken("");
  assert.equal(stored.has("deskloft.controlToken"), false);
  assert.equal(loadControlToken(), null);
});

test("a new token wins over an older one that storage cannot replace", () => {
  saveControlToken("old-token");
  const { setItem } = storage;
  storage.setItem = () => {
    throw new Error("quota");
  };
  try {
    saveControlToken("new-token");
    assert.equal(loadControlToken(), "new-token");
  } finally {
    storage.setItem = setItem;
  }
  saveControlToken("third-token");
  assert.equal(loadControlToken(), "third-token");
});

test("protocols carry the token in hex", () => {
  assert.deepEqual(controlProtocols("t0k,en é"), [
    "deskloft.terminal.v1",
    "deskloft.control.74306b2c656e20c3a9",
  ]);
});

test("maps control responses", async () => {
  saveControlToken("control-token");
  const terminal = { terminalId: "t1", attachCommand: "tmux attach" };
  answer(200, {
    tmux: true,
    agents: ["codex", "nope", 3],
    recentFolders: ["~/p", null],
    terminals: [terminal, null, { terminalId: "t2" }, { terminalId: "", attachCommand: "x" }],
  });
  assert.deepEqual(await fetchControl(), {
    kind: "ready",
    tmux: true,
    agents: ["codex"],
    recentFolders: ["~/p"],
    terminals: [terminal],
  });
  assert.deepEqual(calls[0].init?.headers, { Authorization: "Bearer control-token" });

  const cases = [
    [404, "off"],
    [401, "unauthorized"],
    [403, "unreachable"],
    [500, "unreachable"],
  ] as const;
  for (const [status, kind] of cases) {
    answer(status, { error: "x" });
    assert.deepEqual(await fetchControl(), { kind });
  }
  const lists = { agents: [], recentFolders: [], terminals: [] };
  const incomplete = { tmux: true, ...lists, terminals: undefined };
  for (const body of ["<html>", { ...lists, tmux: "yes" }, incomplete, null]) {
    answer(200, body);
    assert.deepEqual(await fetchControl(), { kind: "unreachable" });
  }
  failNetwork();
  assert.deepEqual(await fetchControl(), { kind: "unreachable" });
});

test("asks the hub without a token, or with one that no header can carry", async () => {
  saveControlToken("");
  answer(404);
  assert.deepEqual(await fetchControl(), { kind: "off" });
  saveControlToken("bad é");
  answer(401);
  assert.deepEqual(await fetchControl(), { kind: "unauthorized" });
  assert.deepEqual(calls.map((c) => c.init?.headers), [{}, {}]);
});

test("launches an agent", async () => {
  saveControlToken("control-token");
  answer(201, { terminalId: "t1", attachCommand: "tmux attach" });
  assert.deepEqual(await launchAgent("codex", "~/p"), {
    terminalId: "t1",
    attachCommand: "tmux attach",
  });
  assert.equal(calls[0].init?.method, "POST");
  assert.equal(calls[0].init?.body, '{"agentKind":"codex","workspacePath":"~/p"}');
  assert.deepEqual(calls[0].init?.headers, {
    Authorization: "Bearer control-token",
    "Content-Type": "application/json",
  });
});

test("failed calls throw the hub's error text", async () => {
  answer(409, { error: "Too many terminals." });
  await assert.rejects(launchAgent("codex", "~/p"), { message: "Too many terminals." });
  await assert.rejects(removeTerminal("t1"), { message: "Too many terminals." });
  answer(500, "oops");
  await assert.rejects(launchAgent("codex", "~/p"), /HTTP 500/);
  await assert.rejects(removeTerminal("t1"), /HTTP 500/);
  answer(201, { terminalId: 7 });
  await assert.rejects(launchAgent("codex", "~/p"), /unexpected/i);
  failNetwork();
  await assert.rejects(launchAgent("codex", "~/p"), /reach/i);
  await assert.rejects(removeTerminal("t1"), /reach/i);
});

test("removing a terminal that is gone succeeds", async () => {
  for (const status of [204, 404]) {
    answer(status);
    await removeTerminal("a/b");
  }
  assert.equal(calls[0].url, "/api/v1/terminals/a%2Fb");
  assert.equal(calls[0].init?.method, "DELETE");
});

test("the token is never part of a URL", async () => {
  saveControlToken("secret-token");
  answer(204);
  await fetchControl();
  await launchAgent("codex", "~/p").catch(() => {});
  await removeTerminal("t1");
  assert.equal(calls.length, 3);
  for (const { url } of calls) {
    assert.doesNotMatch(url, /secret|token|\?/);
  }
});
