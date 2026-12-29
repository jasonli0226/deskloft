import { useEffect, useRef, useState } from "react";
import { mountTerminal, type MountedTerminal } from "./mountTerminal";
import type { TerminalPhase } from "./terminalSocket";

interface Connection {
  phase: TerminalPhase;
  closeCode?: number;
}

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

function describe({ phase, closeCode }: Connection): string {
  const reason = closeCode === undefined ? undefined : REASONS[closeCode];
  return phase === "reconnecting" && reason ? reason : PHASE_TEXT[phase];
}

/** The live terminal of a launched agent. Use `terminalId` as its key. */
export function TerminalView({ terminalId }: { terminalId: string }) {
  const frameRef = useRef<HTMLDivElement>(null);
  const screenRef = useRef<HTMLDivElement>(null);
  const mountedRef = useRef<MountedTerminal | null>(null);
  const [connection, setConnection] = useState<Connection>({ phase: "connecting" });

  useEffect(() => {
    const mounted = mountTerminal(
      screenRef.current!,
      frameRef.current!,
      terminalId,
      (phase, closeCode) => setConnection({ phase, closeCode })
    );
    mountedRef.current = mounted;
    return mounted.dispose;
  }, [terminalId]);

  const { phase } = connection;
  const canRetry = phase === "reconnecting" || phase === "gone";
  return (
    <div className={`terminal-view${phase === "open" ? "" : " terminal-inactive"}`}>
      <div
        ref={frameRef}
        className="terminal-frame"
        role="group"
        aria-label="Terminal of the agent"
        tabIndex={-1}
      >
        <div ref={screenRef} className="terminal-screen" />
      </div>
      <div className="terminal-footer">
        <span>
          <kbd>Ctrl+Shift+Esc</kbd> to leave
        </span>
        <span className="terminal-status">
          <span role="status">{describe(connection)}</span>
          {canRetry && (
            <button
              type="button"
              className="toolbar-btn"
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
