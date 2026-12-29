/** What the user types, pastes and clicks in the terminal, apart from xterm.js itself. */

const KEY_EVENTS = ["keydown", "keypress", "keyup"] as const;
const FULL_RESET = "\x1bc";
/** All control characters except tab and line breaks. */
const PASTED_CONTROLS = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g;

type KeyPress = Pick<KeyboardEvent, "key" | "ctrlKey" | "shiftKey" | "altKey" | "metaKey">;

/** `Escape` and `Tab` belong to the agent, so leaving needs its own keys. */
export const isLeaveKey = (press: KeyPress) =>
  press.key === "Enter" && press.ctrlKey && press.shiftKey && !press.altKey && !press.metaKey;

/** Pasted control characters could end the paste early, and then press Enter. */
export const withoutControls = (text: string) => text.replace(PASTED_CONTROLS, "");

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
