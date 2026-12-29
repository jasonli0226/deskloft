import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { useControlStore } from "./controlStore";
import { ControlTokenForm } from "./ControlTokenForm";
import { LaunchForm } from "./LaunchForm";
import { firstChoice, launchView, rememberedChoice, type LaunchView } from "./launchState";
import { useLaunchStore } from "./launchStore";
import { UnreachableAdvice } from "./UnreachableAdvice";

/** A problem outside this page, which the user can solve and then check again. */
function Problem({ children }: { children: ReactNode }) {
  const checking = useControlStore((s) => s.checking);
  const refresh = useControlStore((s) => s.refresh);
  return (
    <div className="control-note" role="alert">
      <p>{children}</p>
      {/* Not disabled meanwhile, because it would lose the focus. */}
      <button type="button" className="toolbar-btn" onClick={() => void refresh()}>
        {checking ? "Checking…" : "Try again"}
      </button>
    </div>
  );
}

const PROBLEMS: Partial<Record<LaunchView, ReactNode>> = {
  "control-off": (
    <>
      Control is off. Restart the hub with <code>deskloft hub --control</code>.
    </>
  ),
  unreachable: <UnreachableAdvice />,
  "no-tmux": "Launching agents needs tmux 3.2 or newer. Install it, then try again.",
  "no-agents": (
    <>
      No supported agent was found on the hub's PATH. The hub looks for <code>claude</code>,{" "}
      <code>codex</code>, <code>agy</code>, <code>pi</code> and <code>jas</code>.
    </>
  ),
};

/** Asks the hub again each time the dialog opens. An older answer may no longer be true. */
function useFreshStatus() {
  const status = useControlStore((s) => s.status);
  const [hasAsked, setHasAsked] = useState(false);
  useEffect(() => {
    void useControlStore
      .getState()
      .refresh()
      .then(() => setHasAsked(true));
  }, []);
  return hasAsked ? status : null;
}

/** Forgets the error of the last launch when the view tells more about it. */
function useOutdatedError(view: LaunchView) {
  const { error, isUncertain, clearError } = useLaunchStore();
  // No view tells whether the agent runs.
  const isOutdated = error !== null && !isUncertain && view !== "form" && view !== "loading";
  useEffect(() => {
    if (isOutdated) clearError();
  }, [isOutdated]);
}

/** Above the views that do not show the error of the last launch themselves. */
function UncertainLaunch() {
  const { error, isUncertain } = useLaunchStore();
  if (!isUncertain) return null;
  return (
    <p className="dismiss-error" role="alert">
      {error}
    </p>
  );
}

function DialogBody() {
  const status = useFreshStatus();
  const [remembered] = useState(rememberedChoice);
  const view = launchView(status);
  useOutdatedError(view);

  if (view === "loading") return <div className="control-note">Checking access to the hub…</div>;
  if (view !== "form" || status?.kind !== "ready") {
    const isTokenMissing = view === "needs-token";
    return (
      <>
        <UncertainLaunch />
        {isTokenMissing ? <ControlTokenForm takesFocus /> : <Problem>{PROBLEMS[view]}</Problem>}
      </>
    );
  }
  const { agents, recentFolders } = status;
  return (
    <LaunchForm
      agents={agents}
      recentFolders={recentFolders}
      initial={firstChoice(remembered, status)}
    />
  );
}

/** Enter opened the dialog or sent the token. While it is still down, it must not do more. */
function ignoreHeldEnter(event: KeyboardEvent) {
  if (event.key === "Enter" && event.repeat) event.preventDefault();
}

function OpenDialog() {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const close = useLaunchStore((s) => s.close);

  useLayoutEffect(() => {
    const dialog = dialogRef.current!;
    dialog.showModal();
    // Gives the focus back to the button. Removing the element alone would not.
    return () => dialog.close();
  }, []);

  return (
    <dialog
      ref={dialogRef}
      className="launch-dialog"
      aria-labelledby="launch-title"
      onClose={close}
      onKeyDown={ignoreHeldEnter}
    >
      <header className="launch-header">
        <h2 id="launch-title" className="drawer-title">
          New agent
        </h2>
        <button
          type="button"
          className="close-btn"
          onClick={close}
          title="Close (Esc)"
          aria-label="Close"
        >
          ✕
        </button>
      </header>
      <DialogBody />
    </dialog>
  );
}

/** Launches agents. The loft shortcuts are off while it is open; see `App`. */
export function NewAgentDialog() {
  return useLaunchStore((s) => s.isOpen) ? <OpenDialog /> : null;
}
