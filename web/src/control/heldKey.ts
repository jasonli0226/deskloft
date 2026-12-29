/**
 * Enter can still be down when it has launched an agent. Its repeats must not reach that agent,
 * where they could confirm the first question.
 */

const CAPTURE = { capture: true };

let stopIgnoring: (() => void) | null = null;

/** Ignores repeats of keys that are down now, until the next release of a key. */
export function ignoreHeldKeys(page: EventTarget) {
  stopIgnoring?.();
  const pressedSince = new Set<string>();
  const onKeyDown = (event: Event) => {
    const { code, repeat } = event as KeyboardEvent;
    if (!repeat) pressedSince.add(code);
    if (pressedSince.has(code)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  stopIgnoring = () => {
    page.removeEventListener("keydown", onKeyDown, CAPTURE);
    page.removeEventListener("keyup", stopIgnoring!, CAPTURE);
    stopIgnoring = null;
  };
  page.addEventListener("keydown", onKeyDown, CAPTURE);
  page.addEventListener("keyup", stopIgnoring, CAPTURE);
}
