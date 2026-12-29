import { useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type RefObject } from "react";
import { afterPhase, describeConnection, FIRST_CONNECTION } from "./connectionStatus";
import { holdKeys, takeKeysFor } from "./keyHold";
import { mountTerminal, type MountedTerminal } from "./mountTerminal";

export interface TerminalViewProps {
  terminalId: string;
}

/** Belongs to a terminal that has the focus. Holds the keys if it goes away like that. */
function useKeysAfterRemoval(screenRef: RefObject<HTMLDivElement | null>) {
  // A layout effect, because it is cleaned up while the terminal still has the focus.
  useLayoutEffect(() => {
    const screen = screenRef.current!;
    return () => {
      if (screen.contains(document.activeElement)) holdKeys();
    };
  }, []);
}

interface TerminalHintProps {
  isScrolledBack: boolean;
  hasFocus: boolean;
}

function TerminalHint({ isScrolledBack, hasFocus }: TerminalHintProps) {
  const focusHint = hasFocus ? (
    <>
      <kbd>Ctrl+Shift+Enter</kbd> to leave
    </>
  ) : (
    "Click the terminal to type"
  );
  return (
    <span>
      {/* Always there, because a new element would not be announced. */}
      <span className="terminal-scrolled" role="status">
        {isScrolledBack && (
          <>
            Typing is ignored while scrolled back. Press <kbd>q</kbd> or scroll to the end.
          </>
        )}
      </span>
      {!isScrolledBack && focusHint}
    </span>
  );
}

/** The live terminal of a launched agent. Use `terminalId` as its key. */
export function TerminalView({ terminalId }: TerminalViewProps) {
  const frameRef = useRef<HTMLDivElement>(null);
  const screenRef = useRef<HTMLDivElement>(null);
  const mountedRef = useRef<MountedTerminal | null>(null);
  const [connection, setConnection] = useState(FIRST_CONNECTION);
  const [isScrolledBack, setIsScrolledBack] = useState(false);
  const [hasFocus, setHasFocus] = useState(false);
  useKeysAfterRemoval(screenRef);

  useEffect(() => {
    let stopWaiting = () => {};
    const mounted = mountTerminal(screenRef.current!, frameRef.current!, terminalId, {
      onPhase: (phase, closeCode) => {
        setConnection((last) => afterPhase(last, phase, closeCode));
        // Not earlier, because a terminal that is not connected drops what is typed.
        if (phase === "open" || phase === "gone") {
          stopWaiting = takeKeysFor(terminalId, () => mounted.focus());
        }
      },
      onScrolledBack: setIsScrolledBack,
    });
    mountedRef.current = mounted;
    return () => {
      stopWaiting();
      mounted.dispose();
    };
  }, [terminalId]);

  // The frame only has the focus after the user has left the terminal.
  const onFocus = (event: FocusEvent) => setHasFocus(event.target !== frameRef.current);
  // When the user goes to another window, the focus comes back with them.
  const onBlur = (event: FocusEvent) => {
    if (event.target !== document.activeElement) setHasFocus(false);
  };

  const isOpen = connection.shown === "open";
  const viewClass = `terminal-view${isOpen ? "" : " terminal-inactive"}`;
  return (
    <div className={`${viewClass}${hasFocus ? " terminal-focused" : ""}`}>
      <div
        ref={frameRef}
        className="terminal-frame"
        role="group"
        aria-label="Terminal of the agent"
        tabIndex={-1}
        onFocus={onFocus}
        onBlur={onBlur}
      >
        <div ref={screenRef} className="terminal-screen" />
      </div>
      <div className="terminal-footer">
        <TerminalHint isScrolledBack={isOpen && isScrolledBack} hasFocus={hasFocus} />
        <span className="terminal-status">
          <span role="status">{describeConnection(connection)}</span>
          {connection.hasFailed && (
            <button
              type="button"
              className="toolbar-btn"
              disabled={!connection.canRetry}
              onClick={() => mountedRef.current?.retry()}
            >
              Connect now
            </button>
          )}
        </span>
      </div>
    </div>
  );
}
