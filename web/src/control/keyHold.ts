/**
 * A terminal can go away while the user types to its agent. The next keys are still meant for
 * the agent, so they must not become shortcuts of the loft, or press a button.
 */
import { create } from "zustand";
import { isLeaveKey } from "./terminalInput.ts";

/** Whether keys are held. `KeyHoldNotice` then tells the user how to go on. */
export const useKeyHold = create<{ isHeld: boolean }>(() => ({ isHeld: false }));

const CAPTURE = { capture: true };

let stopListening: (() => void) | null = null;

/** Letters, digits, Space and Enter. The browser keeps keys such as F5, and its own shortcuts. */
const isTyping = ({ key, ctrlKey, metaKey }: KeyboardEvent) =>
  (key.length === 1 || key === "Enter") && !ctrlKey && !metaKey;

function onKeyDown(event: Event) {
  const press = event as KeyboardEvent;
  if (press.key === "Tab") {
    // The browser moves the focus after this, starting at the notice.
    setTimeout(releaseKeys, 0);
    return;
  }
  press.stopImmediatePropagation();
  if (isTyping(press)) press.preventDefault();
  if (isLeaveKey(press)) releaseKeys();
}

/** Starts at once, and lasts until the user clicks, or presses Tab or the leave key. */
export function holdKeys(page: EventTarget = window) {
  releaseKeys();
  page.addEventListener("keydown", onKeyDown, CAPTURE);
  page.addEventListener("pointerdown", releaseKeys, CAPTURE);
  stopListening = () => {
    page.removeEventListener("keydown", onKeyDown, CAPTURE);
    page.removeEventListener("pointerdown", releaseKeys, CAPTURE);
  };
  useKeyHold.setState({ isHeld: true });
}

export function releaseKeys() {
  stopListening?.();
  stopListening = null;
  useKeyHold.setState({ isHeld: false });
}

/** For an element that takes the focus and the keys itself. Tells whether there are any. */
export function takeKeys(): boolean {
  const { isHeld } = useKeyHold.getState();
  if (isHeld) releaseKeys();
  return isHeld;
}
