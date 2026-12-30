import assert from "node:assert/strict";
import { test } from "node:test";
import {
  bindInput,
  createReplyGate,
  createVersionReply,
  handleTerminalKey,
  isLeaveKey,
  isScrolledBack,
  isShiftEnter,
  SHIFT_ENTER,
  withoutControls,
} from "./terminalInput.ts";

const LEAVE = {
  key: "Enter",
  ctrlKey: true,
  shiftKey: true,
  altKey: false,
  metaKey: false,
};

const SHIFT_ENTER_KEY = {
  key: "Enter",
  ctrlKey: false,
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

test("Shift+Enter sends CSI u once on keydown and suppresses xterm.js Enter", () => {
  assert.equal(isShiftEnter(SHIFT_ENTER_KEY), true);
  for (const change of [
    { shiftKey: false },
    { ctrlKey: true },
    { altKey: true },
    { metaKey: true },
    { key: "a" },
  ]) {
    assert.equal(isShiftEnter({ ...SHIFT_ENTER_KEY, ...change }), false);
  }

  const sent: string[] = [];
  let left = 0;
  const actions = {
    onLeave: () => (left += 1),
    onSend: (data: string) => sent.push(data),
  };

  for (const type of ["keydown", "keypress", "keyup"]) {
    let prevented = false;
    const pass = handleTerminalKey(
      { ...SHIFT_ENTER_KEY, type, preventDefault: () => (prevented = true) },
      actions
    );
    assert.equal(pass, false, type);
    assert.equal(prevented, true, type);
  }
  assert.deepEqual(sent, [SHIFT_ENTER]);
  assert.equal(left, 0);

  // Do not intercept during IME composition or for plain Enter.
  let prevented = false;
  assert.equal(
    handleTerminalKey(
      { ...SHIFT_ENTER_KEY, type: "keydown", isComposing: true, preventDefault: () => (prevented = true) },
      actions
    ),
    true
  );
  assert.equal(
    handleTerminalKey(
      { ...SHIFT_ENTER_KEY, shiftKey: false, type: "keydown", preventDefault: () => (prevented = true) },
      actions
    ),
    true
  );
  assert.equal(prevented, false);
  assert.deepEqual(sent, [SHIFT_ENTER]);

  // Ctrl+Shift+Enter still leaves the terminal instead of sending Shift+Enter.
  assert.equal(
    handleTerminalKey(
      { ...LEAVE, type: "keydown", preventDefault: () => (prevented = true) },
      actions
    ),
    false
  );
  assert.equal(prevented, true);
  assert.equal(left, 1);
  assert.deepEqual(sent, [SHIFT_ENTER]);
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

test("tmux learns the terminal's version once per connection", () => {
  const sent: string[] = [];
  const version = createVersionReply(() => true, (data) => sent.push(data));
  version.asked();
  version.asked();
  assert.deepEqual(sent, ["\x1bP>|xterm.js\x1b\\"]);
  version.connected();
  version.asked();
  version.asked();
  assert.equal(sent.length, 2);
});

test("a version query of an older connection is not answered, and costs no answer", () => {
  let isOpen = false;
  let sent = 0;
  const version = createVersionReply(() => isOpen, () => (sent += 1));
  version.connected();
  version.asked();
  assert.equal(sent, 0);
  isOpen = true;
  version.asked();
  assert.equal(sent, 1);
});

test("tmux does not take the version for a terminal with other features", () => {
  let name = "";
  createVersionReply(() => true, (data) => (name = data.slice("\x1bP>|".length))).asked();
  // tmux changes the features of the client for these names.
  for (const known of ["XTerm(", "tmux ", "iTerm2 "]) assert.ok(!name.startsWith(known), known);
});

test("the title tells whether tmux ignores what is typed", () => {
  assert.equal(isScrolledBack("DeskLoft: scrolled back"), true);
  assert.equal(isScrolledBack("DeskLoft"), false);
  assert.equal(isScrolledBack(""), false);
});
