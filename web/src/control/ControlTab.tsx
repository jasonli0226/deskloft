import { useEffect, useRef, useState } from "react";
// Not in TerminalView: Vite does not load the styles of a chunk again after a failure.
import "@xterm/xterm/css/xterm.css";
import { useCopyFeedback } from "../inspector/useCopyFeedback";
import { reconnectDelayMs } from "../reconnect";
import type { AgentSession } from "../types";
import type { ControlStatus } from "./controlApi";
import { attachCommandOf, useControlStore } from "./controlStore";
import { ControlTokenForm } from "./ControlTokenForm";
import { StopAgent } from "./StopAgent";
import { TerminalLoader } from "./TerminalLoader";

interface ControlTabProps {
  session: AgentSession;
  isExpanded: boolean;
  /** `null` when there is no room to expand. */
  onToggleExpand: (() => void) | null;
}

const STATUS_TEXT = {
  running: "The agent is running.",
  exited: "The agent has exited. This is its last screen.",
  lost: "The terminal is lost, because tmux no longer has it. You can only remove this desk.",
};

/** Asks the hub about control, and again until it can be reached. */
function useControlAccess(terminalId: string) {
  const status = useControlStore((s) => s.status);
  const access = useControlStore((s) => s.access);
  const failedAttempts = useRef(0);

  useEffect(() => {
    const { access: known, refresh } = useControlStore.getState();
    // An older answer does not know a terminal that was launched since.
    if (attachCommandOf(known, terminalId) === null) void refresh();
  }, [terminalId]);

  useEffect(() => {
    // With access, the terminal does this when it reconnects.
    if (status?.kind !== "unreachable" || access) {
      failedAttempts.current = 0;
      return;
    }
    const delay = reconnectDelayMs(failedAttempts.current);
    failedAttempts.current += 1;
    const timer = window.setTimeout(() => void useControlStore.getState().refresh(), delay);
    return () => window.clearTimeout(timer);
  }, [status, access]);

  return { status, access };
}

interface NoAccessProps {
  status: ControlStatus | null;
  /** Whether the user was typing into the terminal that this replaces. */
  hadFocus: boolean;
}

/** Shown instead of the terminal until the hub grants access. */
function NoAccess({ status, hadFocus }: NoAccessProps) {
  const refresh = useControlStore((s) => s.refresh);
  if (status?.kind === "unauthorized") return <ControlTokenForm takesFocus={hadFocus} />;
  if (status?.kind !== "off" && status?.kind !== "unreachable") {
    return <div className="control-note">Checking access to the hub…</div>;
  }
  return (
    <div className="control-note" role="alert">
      {status.kind === "off" ? (
        <p>
          This hub runs without control. Start it with <code>deskloft hub --control</code>.
        </p>
      ) : (
        <p>
          The hub cannot be reached, or it refuses control from this address, for example through
          a proxy. Open the page through <code>http://127.0.0.1</code> on the machine that runs
          the hub. Trying again…
        </p>
      )}
      <button type="button" className="toolbar-btn" onClick={() => void refresh()}>
        Check now
      </button>
    </div>
  );
}

function CopyAttachCommand({ terminalId }: { terminalId: string }) {
  const { copiedKey, copy } = useCopyFeedback();
  const [isMissing, setIsMissing] = useState(false);

  const onClick = async () => {
    const command = await useControlStore.getState().findAttachCommand(terminalId);
    setIsMissing(command === null);
    if (command !== null) copy("attach", command);
  };

  const label = isMissing ? "No answer. Copy again" : "Copy attach command";
  return (
    <button
      type="button"
      className="toolbar-btn"
      title="Opens this agent in a normal terminal"
      onClick={() => void onClick()}
    >
      {copiedKey === "attach" ? "Copied" : label}
    </button>
  );
}

/** Controls a launched agent. Its terminal stays when the desk gets another session. */
export function ControlTab({ session, isExpanded, onToggleExpand }: ControlTabProps) {
  const terminalId = session.terminalId!;
  const { status, access } = useControlAccess(terminalId);
  const terminalHasFocus = useRef(false);

  if (!access) {
    return (
      <div className="control-tab">
        <NoAccess status={status} hadFocus={terminalHasFocus.current} />
      </div>
    );
  }

  const terminalStatus = session.terminalStatus ?? "running";
  const isLost = terminalStatus === "lost";
  const actions = (
    <>
      {onToggleExpand && (
        <button
          type="button"
          className="toolbar-btn"
          onClick={onToggleExpand}
        >
          {isExpanded ? "Shrink" : "Expand"}
        </button>
      )}
      {!isLost && <CopyAttachCommand key={terminalId} terminalId={terminalId} />}
    </>
  );
  return (
    <div className="control-tab">
      <StopAgent
        key={terminalId}
        terminalId={terminalId}
        isRunning={terminalStatus === "running"}
        actions={actions}
      />
      {/* Always one line. When a terminal of an ended agent shrinks, tmux moves the top of its
          last screen out of view. */}
      <div className="agent-status" role="status">
        {STATUS_TEXT[terminalStatus]}
      </div>
      {!isLost && (
        <TerminalLoader
          terminalId={terminalId}
          onFocusChange={(hasFocus) => (terminalHasFocus.current = hasFocus)}
        />
      )}
    </div>
  );
}
