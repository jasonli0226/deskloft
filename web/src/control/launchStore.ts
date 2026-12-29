/** The New agent dialog. A launch goes on here while the dialog is closed. */
import { create } from "zustand";
import { useLabStore } from "../store.ts";
import { launchAgent, UncertainLaunchError } from "./controlApi.ts";
import { useControlStore } from "./controlStore.ts";
import { holdKeys, watchTyping } from "./keyHold.ts";
import { followUp, rememberChoice, type LaunchChoice } from "./launchState.ts";

/**
 * A launch can be faster than a double click. The second click would then hit what is behind
 * the dialog, and take the focus from the new terminal. This is the usual limit for the time
 * between the two clicks.
 */
export const MIN_LAUNCH_MS = 500;

interface LaunchState {
  isOpen: boolean;
  isLaunching: boolean;
  /** What the user has entered. `null` until the form is shown. */
  draft: LaunchChoice | null;
  /** Why the last launch failed. */
  error: string | null;
  /** Whether the agent may run in spite of the `error`. */
  isUncertain: boolean;
  open: () => void;
  /** Does not stop a launch. */
  close: () => void;
  edit: (draft: LaunchChoice) => void;
  clearError: () => void;
  /** Does nothing during another launch. */
  launch: (choice: LaunchChoice) => Promise<void>;
}

export const useLaunchStore = create<LaunchState>((set, get) => {
  const finish = (terminalId: string, before: string | null) => {
    const { selectionKey, selectTerminal } = useLabStore.getState();
    const next = followUp({ isOpen: get().isOpen, before, now: selectionKey });
    set({ isOpen: false, isLaunching: false, draft: null });
    if (next === "type") holdKeys(window, terminalId);
    if (next !== "nothing") selectTerminal(terminalId);
  };

  return {
    isOpen: false,
    isLaunching: false,
    draft: null,
    error: null,
    isUncertain: false,

    open: () => set({ isOpen: true }),
    close: () => {
      set({ isOpen: false });
      // During a launch, the dialog may open again and then shows what goes on.
      if (!get().isLaunching) set({ draft: null, error: null, isUncertain: false });
    },
    edit: (draft) => set({ draft }),
    clearError: () => set({ error: null, isUncertain: false }),

    launch: async ({ kind, folder }) => {
      if (get().isLaunching) return;
      const draft = { kind, folder: folder.trim() };
      const before = useLabStore.getState().selectionKey;
      set({ isLaunching: true, draft, error: null, isUncertain: false });
      const stopWatching = watchTyping();
      const doubleClickIsOver = new Promise((resolve) => setTimeout(resolve, MIN_LAUNCH_MS));
      try {
        const { terminalId } = await launchAgent(kind, draft.folder);
        rememberChoice(draft);
        await doubleClickIsOver;
        finish(terminalId, before);
      } catch (failure) {
        await doubleClickIsOver;
        const error = failure instanceof Error ? failure.message : "Could not launch the agent";
        set({ isLaunching: false, error, isUncertain: failure instanceof UncertainLaunchError });
        // The token may be the reason. The dialog then asks for a new one.
        void useControlStore.getState().refresh();
      } finally {
        stopWatching();
      }
    },
  };
});
