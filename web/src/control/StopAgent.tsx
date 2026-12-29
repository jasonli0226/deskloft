import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { removeTerminal } from "./controlApi";
import { useControlStore } from "./controlStore";

interface StopAgentProps {
  terminalId: string;
  /** Asks first. An agent that has ended loses nothing but its last screen. */
  isRunning: boolean;
  actions: ReactNode;
}

/** The buttons above the terminal, with **Stop agent** or **Remove** as the last one. */
export function StopAgent({ terminalId, isRunning, actions }: StopAgentProps) {
  const [isAsking, setIsAsking] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const stopRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const showsQuestion = isAsking && isRunning && !isBusy;

  useEffect(() => {
    if (showsQuestion) cancelRef.current?.focus();
  }, [showsQuestion]);

  const cancel = () => {
    setIsAsking(false);
    stopRef.current?.focus();
  };

  const remove = async () => {
    setIsAsking(false);
    setIsBusy(true);
    setError(null);
    try {
      // Stays busy: the hub removes the desk, and the panel closes with it.
      await removeTerminal(terminalId);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not remove the terminal");
      setIsBusy(false);
      // The token may be the reason. The tab then asks for a new one.
      void useControlStore.getState().refresh();
    }
  };

  const onQuestionKey = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    // Would also close the Inspector.
    event.stopPropagation();
    cancel();
  };

  const idleLabel = isRunning ? "Stop agent" : "Remove";
  const busyLabel = isRunning ? "Stopping…" : "Removing…";
  return (
    <>
      <div className="control-actions">
        {actions}
        <button
          ref={stopRef}
          type="button"
          className="toolbar-btn toolbar-btn-danger control-actions-end"
          disabled={isBusy}
          aria-expanded={isRunning ? showsQuestion : undefined}
          onClick={() => (isRunning ? setIsAsking(true) : void remove())}
        >
          {isBusy ? busyLabel : idleLabel}
        </button>
      </div>
      {showsQuestion && (
        <div
          className="control-confirm"
          role="alertdialog"
          aria-labelledby="stop-question"
          onKeyDown={onQuestionKey}
        >
          <p id="stop-question">Stop this agent? It ends at once, and its desk goes away.</p>
          <button
            type="button"
            className="toolbar-btn toolbar-btn-danger"
            onClick={() => void remove()}
          >
            Yes, stop it
          </button>
          <button ref={cancelRef} type="button" className="toolbar-btn" onClick={cancel}>
            Cancel
          </button>
        </div>
      )}
      {error && (
        <div className="dismiss-error" role="alert">
          {error}
        </div>
      )}
    </>
  );
}
