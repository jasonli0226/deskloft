import assert from "node:assert/strict";
import { test } from "node:test";
import type { ControlStatus } from "./controlApi.ts";
import { firstChoice, followUp, launchView, rememberedChoice, rememberChoice } from "./launchState.ts";

type Ready = Extract<ControlStatus, { kind: "ready" }>;
const ready = (fields: Partial<Ready> = {}): Ready => ({
  kind: "ready",
  tmux: true,
  agents: ["claude-code", "jas"],
  recentFolders: ["~/newest", "~/older"],
  terminals: [],
  ...fields,
});

function useStorage(entries: Record<string, string>) {
  const stored = new Map(Object.entries(entries));
  const localStorage = {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
  };
  Object.assign(globalThis, { window: { localStorage } });
  return stored;
}

test("loading until the hub has answered", () => assert.equal(launchView(null), "loading"));
test("control-off", () => assert.equal(launchView({ kind: "off" }), "control-off"));
test("needs-token", () => assert.equal(launchView({ kind: "unauthorized" }), "needs-token"));
test("unreachable", () => assert.equal(launchView({ kind: "unreachable" }), "unreachable"));
test("no-tmux, also when no agent was found", () => {
  assert.equal(launchView(ready({ tmux: false })), "no-tmux");
  assert.equal(launchView(ready({ tmux: false, agents: [] })), "no-tmux");
});
test("no-agents", () => assert.equal(launchView(ready({ agents: [] })), "no-agents"));
test("form", () => assert.equal(launchView(ready()), "form"));

const NOTHING = { kind: null, folder: null };

test("starts with the last agent and folder", () => {
  const last = { kind: "jas", folder: "~/last" } as const;
  assert.deepEqual(firstChoice(last, ready()), last);
});

test("starts with the first agent and the newest folder without a last launch", () => {
  assert.deepEqual(firstChoice(NOTHING, ready()), { kind: "claude-code", folder: "~/newest" });
  assert.deepEqual(firstChoice(NOTHING, ready({ recentFolders: [] })), {
    kind: "claude-code",
    folder: "",
  });
});

test("the last agent only counts while the hub still finds it", () => {
  const last = { kind: "codex", folder: "~/last" } as const;
  assert.deepEqual(firstChoice(last, ready()), { kind: "claude-code", folder: "~/last" });
});

test("remembers a launch", () => {
  useStorage({});
  rememberChoice({ kind: "pi-agent", folder: "~/p" });
  assert.deepEqual(rememberedChoice(), { kind: "pi-agent", folder: "~/p" });
});

test("ignores broken values in storage", () => {
  const bad = ["", "   ", "relative/path", "{}", "/a\nb", `/${"x".repeat(5000)}`];
  for (const folder of bad) {
    useStorage({ "deskloft.launchAgent": "toString", "deskloft.launchFolder": folder });
    assert.deepEqual(rememberedChoice(), NOTHING, JSON.stringify(folder.slice(0, 20)));
  }
  useStorage({ "deskloft.launchAgent": "custom", "deskloft.launchFolder": " ~/p " });
  assert.deepEqual(rememberedChoice(), { kind: null, folder: "~/p" });
});

test("blocked storage is no error", () => {
  const window = {
    get localStorage(): Storage {
      throw new Error("blocked");
    },
  };
  Object.assign(globalThis, { window });
  rememberChoice({ kind: "jas", folder: "~/p" });
  assert.deepEqual(rememberedChoice(), NOTHING);
});

test("a launch that the user watches selects its desk and types there", () => {
  assert.equal(followUp({ isOpen: true, before: null, now: null }), "type");
  assert.equal(followUp({ isOpen: true, before: "a", now: "a" }), "type");
  // The selection can also go away with its desk.
  assert.equal(followUp({ isOpen: true, before: "a", now: null }), "type");
});

test("a launch does not take the place of what the user chose meanwhile", () => {
  assert.equal(followUp({ isOpen: true, before: "a", now: "b" }), "nothing");
  assert.equal(followUp({ isOpen: false, before: null, now: "b" }), "nothing");
  // After closing the dialog, the user may type in this terminal again.
  assert.equal(followUp({ isOpen: false, before: "a", now: "a" }), "nothing");
});

test("after closing the dialog, a launch only selects its desk if there is no other", () => {
  assert.equal(followUp({ isOpen: false, before: null, now: null }), "select");
});
