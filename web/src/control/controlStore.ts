/** What this page knows about the control API. Shared, so that a token is only asked for once. */
import { create } from "zustand";
import { fetchControl, saveControlToken, type ControlStatus } from "./controlApi.ts";

type ControlAccess = Extract<ControlStatus, { kind: "ready" }>;

interface ControlState {
  /** The newest answer of the hub, or `null` before the first one. */
  status: ControlStatus | null;
  /** The last answer to an accepted token. Stays while the hub is only unreachable. */
  access: ControlAccess | null;
  checking: boolean;
  /** Resolves to the newest answer, also if that belongs to a later call. */
  refresh: () => Promise<ControlStatus>;
  /** Uses this token from now on. An empty one is ignored. */
  submitToken: (token: string) => Promise<ControlStatus>;
  /** Asks the hub if the command is not known yet. `null` if that does not help. */
  findAttachCommand: (terminalId: string) => Promise<string | null>;
}

function accessAfter(status: ControlStatus, access: ControlAccess | null): ControlAccess | null {
  if (status.kind === "ready") return status;
  return status.kind === "unreachable" ? access : null;
}

let newest: Promise<ControlStatus> | null = null;

export const useControlStore = create<ControlState>((set, get) => ({
  status: null,
  access: null,
  checking: false,

  refresh: () => {
    const asked: Promise<ControlStatus> = fetchControl().then((status) => {
      // A later call may use another token, so this answer no longer counts.
      if (newest !== null && newest !== asked) return newest;
      set((s) => ({ status, access: accessAfter(status, s.access), checking: false }));
      return status;
    });
    newest = asked;
    set({ checking: true });
    return asked;
  },

  submitToken: (token) => {
    const trimmed = token.trim();
    if (trimmed) {
      saveControlToken(trimmed);
      set({ access: null });
    }
    return get().refresh();
  },

  findAttachCommand: async (terminalId) => {
    const known = attachCommandOf(get().access, terminalId);
    if (known !== null) return known;
    await get().refresh();
    return attachCommandOf(get().access, terminalId);
  },
}));

export function attachCommandOf(access: ControlAccess | null, terminalId: string): string | null {
  const known = access?.terminals.find((terminal) => terminal.terminalId === terminalId);
  return known?.attachCommand ?? null;
}
