import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { holdKeys, useKeyHold } from "../control/keyHold.ts";
import { useLabStore } from "../store.ts";
import { openFromAlert } from "./openFromAlert.ts";

let log: string[] = [];
let isInTerminal = true;
const focused = {
  closest: (selector: string) => (isInTerminal && selector === ".terminal-frame" ? {} : null),
  blur: () => log.push("left"),
};
Object.assign(globalThis, { document: { activeElement: focused } });
useLabStore.subscribe((s) => log.push(`selected ${s.selectedSessionId}`));

beforeEach(() => {
  useLabStore.getState().selectSession("a");
  isInTerminal = true;
  log = [];
});

test("leaves the terminal of another agent before its panel closes", () => {
  openFromAlert("b");
  assert.deepEqual(log, ["left", "selected b"]);
});

test("the user can go on typing to the agent that asks", () => {
  openFromAlert("a");
  assert.equal(log.includes("left"), false);
});

test("leaves the focus alone outside a terminal", () => {
  isInTerminal = false;
  openFromAlert("b");
  assert.deepEqual(log, ["selected b"]);
});

test("no longer waits for the terminal of a launch", () => {
  holdKeys(new EventTarget(), "t1");
  openFromAlert("b");
  assert.equal(useKeyHold.getState().isHeld, false);
});
