import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { holdKeys, releaseKeys, takeKeys, takeKeysFor, useKeyHold } from "./keyHold.ts";

let page = new EventTarget();
let shortcuts: string[] = [];

const isHeld = () => useKeyHold.getState().isHeld;
function press(key: string, fields = {}) {
  const event = Object.assign(new Event("keydown", { cancelable: true }), { key }, fields);
  page.dispatchEvent(event);
  return event;
}

beforeEach(() => {
  mock.timers.enable({ apis: ["setTimeout"] });
  page = new EventTarget();
  shortcuts = [];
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

test("only the awaited terminal gets the keys, and only once", () => {
  // Node calls the listeners of the target in the order in which they were added.
  page = new EventTarget();
  holdKeys(page, "t1");
  page.addEventListener("keydown", () => shortcuts.push("loft"));
  press("h");
  assert.deepEqual(shortcuts, []);
  assert.equal(takeKeysFor("t2"), false);
  assert.equal(isHeld(), true);
  assert.equal(takeKeysFor("t1"), true);
  assert.equal(isHeld(), false);
  assert.equal(takeKeysFor("t1"), false);
});

test("a click ends the wait for a terminal", () => {
  holdKeys(page, "t1");
  page.dispatchEvent(new Event("pointerdown"));
  assert.equal(takeKeysFor("t1"), false);
});

test("a terminal does not take keys that were meant for a closed one", () => {
  assert.equal(takeKeysFor("t1"), false);
  assert.equal(isHeld(), true);
});
