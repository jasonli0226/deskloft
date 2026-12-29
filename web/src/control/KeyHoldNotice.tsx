import { useLayoutEffect, useRef, type FocusEvent } from "react";
import { releaseKeys, useKeyHold } from "./keyHold";

interface NoticeProps {
  /** Whether the keys wait for a new terminal, and not for one that has closed. */
  isWaiting: boolean;
  /** Whether a key was ignored. Without one, most terminals open before the notice appears. */
  hasTyped: boolean;
}

function Notice({ isWaiting, hasTyped }: NoticeProps) {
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
      className={`key-hold-notice${isWaiting && !hasTyped ? " key-hold-waiting" : ""}`}
      role={isWaiting ? "status" : "alert"}
      tabIndex={-1}
      onBlur={onBlur}
    >
      {isWaiting
        ? "Your keys are ignored until the terminal of the new agent is open and you stop typing for a second. Click, or press "
        : "The terminal closed while you were typing, so your keys are ignored. Click, or press "}
      <kbd>Tab</kbd>
      {isWaiting ? ", to stop waiting." : ", to go on."}
    </div>
  );
}

/**
 * Holds the focus after a terminal has gone away with it, or until a new one is there. Belongs
 * before the Inspector, so that Tab does not lead to **Remove**.
 */
export function KeyHoldNotice() {
  const { isHeld, terminalId, hasTyped } = useKeyHold();
  if (!isHeld) return null;
  return <Notice key={terminalId} isWaiting={terminalId !== null} hasTyped={hasTyped} />;
}
