/** What the user types, pastes and clicks in the terminal, apart from xterm.js itself. */

const KEY_EVENTS = ["keydown", "keypress", "keyup"] as const;
const FULL_RESET = "\x1bc";
/** tmux gives terminals that it knows by name other features, but it does not know this one. */
const VERSION_REPLY = "\x1bP>|xterm.js\x1b\\";
/** Set by the hub; see `TITLE` in `src/terminal/tmux.rs`. */
const SCROLLED_BACK_TITLE = "DeskLoft: scrolled back";
/** All control characters except tab and line breaks. */
const PASTED_CONTROLS = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g;

/** CSI u encoding for Shift+Enter; tmux forwards it to agents that ask for extended keys. */
export const SHIFT_ENTER = "\x1b[13;2u";

type KeyPress = Pick<KeyboardEvent, "key" | "ctrlKey" | "shiftKey" | "altKey" | "metaKey">;

export interface TerminalKeyEvent extends KeyPress {
  type: string;
  isComposing?: boolean;
  preventDefault: () => void;
}

export interface TerminalKeyActions {
  onLeave: () => void;
  onSend: (data: string) => void;
}

/** `Escape` and `Tab` belong to the agent, so leaving needs its own keys. */
export const isLeaveKey = (press: KeyPress) =>
  press.key === "Enter" && press.ctrlKey && press.shiftKey && !press.altKey && !press.metaKey;

/** `Shift+Enter` without other modifiers inserts a new line in agents with extended keys. */
export const isShiftEnter = (press: KeyPress) =>
  press.key === "Enter" && press.shiftKey && !press.ctrlKey && !press.altKey && !press.metaKey;

/** Custom xterm.js key handler; returns false when DeskLoft handled the key instead of xterm.js. */
export function handleTerminalKey(
  event: TerminalKeyEvent,
  actions: TerminalKeyActions
): boolean {
  if (isLeaveKey(event)) {
    event.preventDefault();
    if (event.type === "keydown") actions.onLeave();
    return false;
  }
  if (!event.isComposing && isShiftEnter(event)) {
    event.preventDefault();
    if (event.type === "keydown") actions.onSend(SHIFT_ENTER);
    return false;
  }
  return true;
}

/** Pasted control characters could end the paste early, and then press Enter. */
export const withoutControls = (text: string) => text.replace(PASTED_CONTROLS, "");

/** Whether tmux shows older output, and so ignores what is typed. Also true for other viewers. */
export const isScrolledBack = (title: string) => title === SCROLLED_BACK_TITLE;

interface InputTarget {
  paste: (text: string) => void;
  focus: () => void;
}

/** Returns a function that removes all listeners. `frame` contains `screen`. */
export function bindInput(
  screen: EventTarget,
  frame: EventTarget,
  terminal: InputTarget
): () => void {
  // xterm.js has seen the keys by now. Shortcuts of the page must not.
  const keepKeys = (event: Event) => event.stopPropagation();
  const paste = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
    const text = (event as ClipboardEvent).clipboardData?.getData("text/plain");
    if (text) terminal.paste(withoutControls(text));
  };
  // The rows do not fill the frame. The browser would give the focus to the frame.
  const focus = (event: Event) => {
    event.preventDefault();
    terminal.focus();
  };

  for (const name of KEY_EVENTS) screen.addEventListener(name, keepKeys);
  screen.addEventListener("paste", paste, { capture: true });
  frame.addEventListener("mousedown", focus);
  return () => {
    for (const name of KEY_EVENTS) screen.removeEventListener(name, keepKeys);
    screen.removeEventListener("paste", paste, { capture: true });
    frame.removeEventListener("mousedown", focus);
  };
}

export interface ReplyGate {
  /** Clears the screen for the output of a new connection. */
  restart: () => void;
  isOpen: () => boolean;
}

/**
 * Output of an older connection can still wait to be drawn. xterm.js would answer the queries
 * in it on the new connection, so nothing may be sent until the reset after it is done.
 */
export function createReplyGate(write: (data: string, done: () => void) => void): ReplyGate {
  let pendingResets = 0;
  return {
    restart: () => {
      pendingResets += 1;
      write(FULL_RESET, () => (pendingResets -= 1));
    },
    isOpen: () => pendingResets === 0,
  };
}

export interface VersionReply {
  /** To be called for each new connection. */
  connected: () => void;
  /** To be called for each version query. */
  asked: () => void;
}

/**
 * tmux asks for the version when it attaches. Until it knows, it holds each Esc back for half a
 * second. A second query could only come from a program, and the answer would be typed to the
 * agent.
 */
export function createVersionReply(
  canSend: () => boolean,
  send: (data: string) => void
): VersionReply {
  let isDue = true;
  return {
    connected: () => {
      isDue = true;
    },
    asked: () => {
      if (!isDue || !canSend()) return;
      isDue = false;
      send(VERSION_REPLY);
    },
  };
}
