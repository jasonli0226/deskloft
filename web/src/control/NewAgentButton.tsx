import { useEffect } from "react";
import { useLabStore } from "../store";
import { useControlStore } from "./controlStore";
import { useLaunchStore } from "./launchStore";

/** A demo hub can only launch agents if it also runs with `--control`, so this asks it. */
function useIsOffered(): boolean {
  const isDemo = useLabStore((s) => s.demoMode);
  const isConnected = useLabStore((s) => s.connected);
  const status = useControlStore((s) => s.status);

  useEffect(() => {
    // Again after each reconnect, because the hub may have been restarted with other options.
    if (isDemo && isConnected) void useControlStore.getState().refresh();
  }, [isDemo, isConnected]);

  return !isDemo || (status !== null && status.kind !== "off");
}

/** Opens the New agent dialog. Also tells about a launch that goes on without the dialog. */
export function NewAgentButton() {
  const isOffered = useIsOffered();
  const isLaunching = useLaunchStore((s) => s.isLaunching);
  const hasFailed = useLaunchStore((s) => s.error !== null && !s.isOpen);
  const isUncertain = useLaunchStore((s) => s.isUncertain);
  if (!isOffered) return null;

  const failedLabel = isUncertain ? "Launch unclear" : "Launch failed";
  const failedTitle = isUncertain
    ? "The agent may have started anyway"
    : "Shows why the agent did not start";
  const idleLabel = hasFailed ? failedLabel : "New agent";
  return (
    <button
      type="button"
      className={`new-agent-btn${hasFailed ? " new-agent-failed" : ""}`}
      aria-haspopup="dialog"
      title={hasFailed ? failedTitle : "Launch an agent in a folder"}
      onClick={() => useLaunchStore.getState().open()}
    >
      {isLaunching ? "Launching…" : idleLabel}
    </button>
  );
}
