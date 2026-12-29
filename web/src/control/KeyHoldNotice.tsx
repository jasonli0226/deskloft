import { useLayoutEffect, useRef, type FocusEvent } from "react";
import { releaseKeys, useKeyHold } from "./keyHold";

function Notice() {
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    // Something else may have taken the focus by now, and then gets the keys.
    if (document.activeElement === document.body) ref.current?.focus();
    else releaseKeys();
  }, []);

  // When the user goes to another window, the focus comes back with them.
  const onBlur = (event: FocusEvent) => {
    if (event.target !== document.activeElement) releaseKeys();
  };
  return (
    <div ref={ref} className="key-hold-notice" role="alert" tabIndex={-1} onBlur={onBlur}>
      The terminal closed while you were typing, so your keys are ignored. Click, or press{" "}
      <kbd>Tab</kbd>, to go on.
    </div>
  );
}

/**
 * Holds the focus after a terminal has gone away with it. Belongs before the Inspector, so that
 * Tab does not lead to **Remove**.
 */
export function KeyHoldNotice() {
  return useKeyHold((s) => s.isHeld) ? <Notice /> : null;
}
