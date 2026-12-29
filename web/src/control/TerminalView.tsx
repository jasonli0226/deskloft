import { useEffect, useRef, useState, type FocusEvent } from "react";
import { mountTerminal, type MountedTerminal } from "./mountTerminal";
import type { TerminalPhase } from "./terminalSocket";

export interface TerminalViewProps {
  terminalId: string;
  /** Also stays true while the user is in another window. */
  onFocusChange: (hasFocus: boolean) => void;
}

interface Connection {
  phase: TerminalPhase;
  closeCode?: number;
  /** Whether the last attempt failed, so that the user may want to connect now. */
  hasFailed: boolean;
}

const canRetry = (phase: TerminalPhase) => phase === "reconnecting" || phase === "gone";

const PHASE_TEXT: Record<TerminalPhase, string> = {
  connecting: "Connecting…",
  open: "Connected",
  reconnecting: "Reconnecting…",
  gone: "This terminal no longer exists.",
  unauthorized: "Token refused",
};
/** Close codes that tell the user more than the phase does. */
const REASONS: Record<number, string> = {
  1011: "The hub could not attach. Retrying…",
  4008: "Too slow. Reconnecting…",
  4009: "8 viewers already. Retrying…",
};

/** `connecting` keeps the button, disabled, while the next attempt runs. */
const afterPhase = (last: Connection, phase: TerminalPhase, closeCode?: number): Connection => ({
  phase,
  closeCode,
  hasFailed: canRetry(phase) || (phase === "connecting" && last.hasFailed),
});

function describe({ phase, closeCode }: Connection): string {
  const reason = closeCode === undefined ? undefined : REASONS[closeCode];
  return phase === "reconnecting" && reason ? reason : PHASE_TEXT[phase];
}

/** The live terminal of a launched agent. Use `terminalId` as its key. */
export function TerminalView({ terminalId, onFocusChange }: TerminalViewProps) {
  const frameRef = useRef<HTMLDivElement>(null);
  const screenRef = useRef<HTMLDivElement>(null);
  const mountedRef = useRef<MountedTerminal | null>(null);
  const [connection, setConnection] = useState<Connection>({
    phase: "connecting",
    hasFailed: false,
  });
  const [hasFocus, setHasFocus] = useState(false);

  useEffect(() => {
    const mounted = mountTerminal(
      screenRef.current!,
      frameRef.current!,
      terminalId,
      (phase, closeCode) => setConnection((last) => afterPhase(last, phase, closeCode))
    );
    mountedRef.current = mounted;
    // A terminal that was removed with the focus could not report that.
    onFocusChange(false);
    return mounted.dispose;
  }, [terminalId]);

  const changeFocus = (next: boolean) => {
    setHasFocus(next);
    onFocusChange(next);
  };
  // The frame only has the focus after the user has left the terminal.
  const onFocus = (event: FocusEvent) => changeFocus(event.target !== frameRef.current);
  // When the user goes to another window, the focus comes back with them.
  const onBlur = (event: FocusEvent) => {
    if (event.target !== document.activeElement) changeFocus(false);
  };

  const { phase, hasFailed } = connection;
  const viewClass = `terminal-view${phase === "open" ? "" : " terminal-inactive"}`;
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
        <span>
          {hasFocus ? (
            <>
              <kbd>Ctrl+Shift+Enter</kbd> to leave
            </>
          ) : (
            "Click the terminal to type"
          )}
        </span>
        <span className="terminal-status">
          <span role="status">{describe(connection)}</span>
          {hasFailed && (
            <button
              type="button"
              className="toolbar-btn"
              disabled={!canRetry(phase)}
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
