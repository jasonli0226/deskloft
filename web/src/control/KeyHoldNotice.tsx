import { useLayoutEffect, useRef, type FocusEvent } from "react";
import { releaseKeys, useKeyHold } from "./keyHold";

interface NoticeProps {
  /** Whether the keys wait for a new terminal, and not for one that has closed. */
  isWaiting: boolean;
}

function Notice({ isWaiting }: NoticeProps) {
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    // Something else may have taken the focus by now, and then gets the keys. After a launch that
    // is only the button that opened the dialog.
    if (isWaiting || document.activeElement === document.body) ref.current?.focus();
    else releaseKeys();
  }, []);

  // When the user goes to another window, the focus comes back with them.
  const onBlur = (event: FocusEvent) => {
    if (event.target !== document.activeElement) releaseKeys();
  };
  return (
    <div
      ref={ref}
      className={`key-hold-notice${isWaiting ? " key-hold-waiting" : ""}`}
      role={isWaiting ? "status" : "alert"}
      tabIndex={-1}
      onBlur={onBlur}
    >
      {isWaiting
        ? "The terminal of the new agent is opening. Your keys are ignored until then. Click, or press "
        : "The terminal closed while you were typing, so your keys are ignored. Click, or press "}
      <kbd>Tab</kbd>
      {isWaiting ? ", to stop waiting." : ", to go on."}
    </div>
  );
}

/**
 * Holds the focus after a terminal has gone away with it, or until a new one is there. Belongs before the Inspector, so that
 * Tab does not lead to **Remove**.
 */
export function KeyHoldNotice() {
  const { isHeld, terminalId } = useKeyHold();
  return isHeld ? <Notice key={terminalId} isWaiting={terminalId !== null} /> : null;
}
