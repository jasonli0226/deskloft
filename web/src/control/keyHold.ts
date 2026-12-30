/**
 * A terminal can go away while the user types to its agent. The next keys are still meant for
 * the agent, so they must not become shortcuts of the loft, or press a button. The same goes for
 * keys that come before the terminal of a new agent is there.
 */
import { create } from "zustand";
import { ignoreHeldKeys } from "./heldKey.ts";
import { isLeaveKey } from "./terminalInput.ts";
import { waitForQuiet } from "./tokenEntry.ts";

interface KeyHold {
  /** `KeyHoldNotice` then tells the user how to go on. */
  isHeld: boolean;
  /** The terminal that gets the focus once it is there. `null` if one has closed instead. */
  terminalId: string | null;
  /** Whether a key was ignored that was meant for the terminal of a new agent. */
  hasTyped: boolean;
}

const NOT_HELD: KeyHold = { isHeld: false, terminalId: null, hasTyped: false };

export const useKeyHold = create<KeyHold>(() => NOT_HELD);

const CAPTURE = { capture: true };

let stopListening: (() => void) | null = null;
/** Runs while the user types. */
let typing: ReturnType<typeof waitForQuiet> | null = null;
/** Gives the keys to a terminal that is ready, but waits for a pause in typing. */
let onPause: (() => void) | null = null;

/** Letters, digits, Space and Enter. The browser keeps keys such as F5, and its own shortcuts. */
const isTyping = ({ key, ctrlKey, metaKey }: KeyboardEvent) =>
  (key.length === 1 || key === "Enter") && !ctrlKey && !metaKey;

function noteTyping() {
  if (typing) return typing.keyPressed();
  typing = waitForQuiet(() => {
    typing = null;
    onPause?.();
  });
}

function onKeyDown(event: Event) {
  const press = event as KeyboardEvent;
  if (press.key === "Tab") {
    // The browser moves the focus after this, starting at the notice.
    setTimeout(releaseKeys, 0);
    return;
  }
  press.stopImmediatePropagation();
  if (isTyping(press)) press.preventDefault();
  if (isLeaveKey(press)) return releaseKeys();
  if (useKeyHold.getState().terminalId === null) return;
  noteTyping();
  useKeyHold.setState({ hasTyped: true });
}

/**
 * For the time of a launch. What the user types then is already meant for the agent, so
 * `holdKeys` takes it into account. Returns a function that stops this.
 */
export function watchTyping(page: EventTarget = window): () => void {
  const onPress = (event: Event) => {
    // The key that started the launch can still be down.
    if (!(event as KeyboardEvent).repeat) noteTyping();
  };
  page.addEventListener("keydown", onPress, CAPTURE);
  return () => page.removeEventListener("keydown", onPress, CAPTURE);
}

/** Starts at once, and lasts until the user clicks, or presses Tab or the leave key. */
export function holdKeys(page: EventTarget = window, terminalId: string | null = null) {
  stopListening?.();
  onPause = null;
  // Its listener has to come first, so that a key that is still down does not count as typing.
  if (terminalId !== null) ignoreHeldKeys(page);
  page.addEventListener("keydown", onKeyDown, CAPTURE);
  page.addEventListener("pointerdown", releaseKeys, CAPTURE);
  page.addEventListener("click", releaseKeys, CAPTURE);
  stopListening = () => {
    page.removeEventListener("keydown", onKeyDown, CAPTURE);
    page.removeEventListener("pointerdown", releaseKeys, CAPTURE);
    page.removeEventListener("click", releaseKeys, CAPTURE);
  };
  useKeyHold.setState({
    isHeld: true,
    terminalId,
    hasTyped: terminalId !== null && typing !== null,
  });
}

export function releaseKeys() {
  stopListening?.();
  stopListening = null;
  typing?.stop();
  typing = null;
  onPause = null;
  useKeyHold.setState(NOT_HELD);
}

/** For an element that takes the focus and the keys itself. Tells whether there are any. */
export function takeKeys(): boolean {
  const { isHeld } = useKeyHold.getState();
  if (isHeld) releaseKeys();
  return isHeld;
}

/**
 * For a terminal that is ready for input. If the user waits to type in it, this calls `onTaken`:
 * at once, or after a pause if the user is typing. The start of that text was ignored, so its
 * end, perhaps with Enter, must not reach the agent. Returns a function that stops the wait.
 */
export function takeKeysFor(terminalId: string, onTaken: () => void): () => void {
  if (useKeyHold.getState().terminalId !== terminalId) return () => {};
  const take = () => {
    releaseKeys();
    onTaken();
  };
  if (!typing) {
    take();
    return () => {};
  }
  onPause = take;
  return () => {
    if (onPause === take) onPause = null;
  };
}
