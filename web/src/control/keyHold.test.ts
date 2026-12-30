import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import {
  holdKeys,
  releaseKeys,
  takeKeys,
  takeKeysFor,
  useKeyHold,
  watchTyping,
} from "./keyHold.ts";
import { QUIET_MS } from "./tokenEntry.ts";

let page = new EventTarget();
let shortcuts: string[] = [];
let taken: string[] = [];

const isHeld = () => useKeyHold.getState().isHeld;
const hasTyped = () => useKeyHold.getState().hasTyped;
/** The terminal with this ID is ready. */
const ready = (terminalId: string) => takeKeysFor(terminalId, () => taken.push(terminalId));
function press(key: string, fields = {}, type = "keydown") {
  const press = { key, code: key, repeat: false };
  const event = Object.assign(new Event(type, { cancelable: true }), press, fields);
  page.dispatchEvent(event);
  return event;
}
/** A page whose own listener comes after those of the hold, like in the browser. */
function waitForTerminal(terminalId: string) {
  // Node calls the listeners of the target in the order in which they were added.
  page = new EventTarget();
  holdKeys(page, terminalId);
  page.addEventListener("keydown", (event) => shortcuts.push((event as KeyboardEvent).key));
}

beforeEach(() => {
  mock.timers.enable({ apis: ["setTimeout"] });
  page = new EventTarget();
  shortcuts = [];
  taken = [];
  holdKeys(page);
  page.addEventListener("keydown", (event) => shortcuts.push((event as KeyboardEvent).key));
});
afterEach(() => {
  releaseKeys();
  mock.timers.reset();
});

test("held keys do not reach the loft, however long the user types", () => {
  for (const key of ["h", "1", "[", " ", "Enter", "Escape", "0"]) {
    press(key);
    mock.timers.tick(5000);
  }
  press("h", { altKey: true });
  assert.deepEqual(shortcuts, []);
  assert.equal(isHeld(), true);
});

test("held keys do nothing in the browser either, except for its own shortcuts", () => {
  assert.equal(press(" ").defaultPrevented, true);
  assert.equal(press("Enter").defaultPrevented, true);
  assert.equal(press("r", { ctrlKey: true }).defaultPrevented, false);
  assert.equal(press("r", { metaKey: true }).defaultPrevented, false);
  assert.equal(press("F5").defaultPrevented, false);
});

test("a click ends it", () => {
  page.dispatchEvent(new Event("pointerdown"));
  assert.equal(isHeld(), false);
  press("h");
  assert.deepEqual(shortcuts, ["h"]);
});

test("a click without a pointer event also ends it", () => {
  page.dispatchEvent(new Event("click"));
  assert.equal(isHeld(), false);
  press("h");
  assert.deepEqual(shortcuts, ["h"]);
});

test("the leave key ends it, and is not a shortcut itself", () => {
  press("Enter", { ctrlKey: true, shiftKey: true, altKey: false, metaKey: false });
  assert.equal(isHeld(), false);
  assert.deepEqual(shortcuts, []);
});

test("Tab moves the focus, and ends it afterwards", () => {
  for (const shiftKey of [false, true]) {
    holdKeys(page);
    assert.equal(press("Tab", { shiftKey }).defaultPrevented, false);
    // The browser moves the focus only now, from the notice that must still be there.
    assert.equal(isHeld(), true);
    mock.timers.tick(0);
    assert.equal(isHeld(), false);
  }
});

test("the token field can take the keys over once", () => {
  assert.equal(takeKeys(), true);
  assert.equal(isHeld(), false);
  assert.equal(takeKeys(), false);
  press("h");
  assert.deepEqual(shortcuts, ["h"]);
});

test("holding twice needs one release", () => {
  holdKeys(page);
  releaseKeys();
  press("h");
  assert.deepEqual(shortcuts, ["h"]);
});

test("only the awaited terminal gets the keys, at once and only once", () => {
  waitForTerminal("t1");
  ready("t2");
  assert.equal(isHeld(), true);
  ready("t1");
  assert.equal(isHeld(), false);
  ready("t1");
  assert.deepEqual(taken, ["t1"]);
});

test("a click ends the wait for a terminal", () => {
  waitForTerminal("t1");
  page.dispatchEvent(new Event("pointerdown"));
  ready("t1");
  assert.deepEqual(taken, []);
});

test("a terminal does not take keys that were meant for a closed one", () => {
  ready("t1");
  assert.deepEqual(taken, []);
  assert.equal(isHeld(), true);
});

test("the end of a text whose start was dropped does not reach the terminal either", () => {
  waitForTerminal("t1");
  press("f");
  ready("t1");
  for (const key of ["i", "x", "Enter"]) {
    mock.timers.tick(QUIET_MS - 1);
    press(key);
  }
  mock.timers.tick(QUIET_MS - 1);
  assert.deepEqual([taken, shortcuts, isHeld()], [[], [], true]);
  mock.timers.tick(1);
  assert.deepEqual([taken, isHeld()], [["t1"], false]);
});

test("a pause before the terminal is ready counts too", () => {
  waitForTerminal("t1");
  press("f");
  mock.timers.tick(QUIET_MS);
  ready("t1");
  assert.deepEqual(taken, ["t1"]);
});

test("typing that began during the launch counts too", () => {
  page = new EventTarget();
  const stopWatching = watchTyping(page);
  press("f");
  stopWatching();
  holdKeys(page, "t1");
  assert.equal(hasTyped(), true);
  ready("t1");
  assert.deepEqual(taken, []);
  mock.timers.tick(QUIET_MS);
  assert.deepEqual(taken, ["t1"]);
});

test("the Enter that starts a launch does not count as typing while it is down", () => {
  page = new EventTarget();
  const stopWatching = watchTyping(page);
  press("Enter", { repeat: true });
  stopWatching();
  holdKeys(page, "t1");
  ready("t1");
  assert.deepEqual(taken, ["t1"]);
});

test("tells at once that a key was ignored, and not before", () => {
  waitForTerminal("t1");
  assert.equal(hasTyped(), false);
  press("f");
  assert.equal(hasTyped(), true);
  mock.timers.tick(QUIET_MS);
  assert.equal(hasTyped(), true);
});

test("a click or a terminal that goes away ends the wait for a pause", () => {
  waitForTerminal("t1");
  press("f");
  ready("t1");
  page.dispatchEvent(new Event("pointerdown"));
  mock.timers.tick(QUIET_MS);
  waitForTerminal("t1");
  press("f");
  const cancel = takeKeysFor("t1", () => taken.push("t1"));
  cancel();
  mock.timers.tick(QUIET_MS);
  assert.deepEqual(taken, []);
  assert.equal(isHeld(), true);
});

test("a key that is still down from the launch does nothing until it is released", () => {
  waitForTerminal("t1");
  assert.equal(press("Enter", { repeat: true }).defaultPrevented, true);
  assert.equal(hasTyped(), false);
  ready("t1");
  assert.deepEqual(taken, ["t1"]);
  assert.equal(press("Enter", { repeat: true }).defaultPrevented, true);
  assert.deepEqual(shortcuts, []);
  press("Enter", {}, "keyup");
  press("Enter");
  press("Enter", { repeat: true });
  assert.deepEqual(shortcuts, ["Enter", "Enter"]);
});

test("a key that was pressed after the launch can repeat", () => {
  waitForTerminal("t1");
  ready("t1");
  press("Backspace");
  press("Backspace", { repeat: true });
  press("Enter", { repeat: true });
  assert.deepEqual(shortcuts, ["Backspace", "Backspace"]);
});
