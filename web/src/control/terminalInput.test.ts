import assert from "node:assert/strict";
import { test } from "node:test";
import { bindInput, createReplyGate, isLeaveKey, withoutControls } from "./terminalInput.ts";

const LEAVE = {
  key: "Enter",
  ctrlKey: true,
  shiftKey: true,
  altKey: false,
  metaKey: false,
};

test("only Ctrl+Shift+Enter leaves the terminal", () => {
  assert.equal(isLeaveKey(LEAVE), true);
  const others = [
    { ctrlKey: false },
    { shiftKey: false },
    { altKey: true },
    { metaKey: true },
    { key: "Escape" },
    { key: "Tab" },
  ];
  for (const change of others) assert.equal(isLeaveKey({ ...LEAVE, ...change }), false);
});

test("pasted text cannot end the paste or press keys", () => {
  assert.equal(withoutControls("a\x1b[201~\rb\x03\x7f\x9bc"), "a[201~\rbc");
  assert.equal(withoutControls("tab\t line\r\n 漢😀é"), "tab\t line\r\n 漢😀é");
});

function bound() {
  const screen = new EventTarget();
  const frame = new EventTarget();
  const pasted: string[] = [];
  let focused = 0;
  const release = bindInput(screen, frame, {
    paste: (text) => pasted.push(text),
    focus: () => (focused += 1),
  });
  const fire = (target: EventTarget, name: string, fields = {}) => {
    const event = Object.assign(new Event(name, { cancelable: true }), fields);
    target.dispatchEvent(event);
    return event;
  };
  return { screen, frame, pasted, release, fire, focusCount: () => focused };
}

test("the page does not see the keys of the terminal", () => {
  const { screen, fire, release } = bound();
  // `cancelBubble` tells whether the propagation was stopped.
  for (const name of ["keydown", "keypress", "keyup"]) {
    assert.equal(fire(screen, name).cancelBubble, true, name);
  }
  release();
  assert.equal(fire(screen, "keydown").cancelBubble, false);
});

test("filters each paste, until it is released", () => {
  const { screen, pasted, fire, release } = bound();
  const clipboardData = { getData: () => "one\x1b[201~\rtwo" };
  const event = fire(screen, "paste", { clipboardData });
  assert.deepEqual(pasted, ["one[201~\rtwo"]);
  assert.equal(event.defaultPrevented && event.cancelBubble, true);
  release();
  fire(screen, "paste", { clipboardData });
  assert.equal(pasted.length, 1);
});

test("a press anywhere in the frame focuses the terminal", () => {
  const { frame, fire, release, focusCount } = bound();
  // Prevented, because the browser would focus the frame afterwards.
  assert.equal(fire(frame, "mousedown").defaultPrevented, true);
  assert.equal(focusCount(), 1);
  release();
  fire(frame, "mousedown");
  assert.equal(focusCount(), 1);
});

test("nothing is answered or typed until the output of the older connection is shown", () => {
  const queue: { data: string | Uint8Array; done?: () => void }[] = [];
  const gate = createReplyGate((data, done) => queue.push({ data, done }));
  assert.equal(gate.isOpen(), true);
  gate.restart();
  assert.equal(queue[0].data, "\x1bc");
  assert.equal(gate.isOpen(), false);
  gate.restart();
  queue[0].done?.();
  assert.equal(gate.isOpen(), false);
  queue[1].done?.();
  assert.equal(gate.isOpen(), true);
});
