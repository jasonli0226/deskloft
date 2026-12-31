import { create } from "zustand";
import { moveSessionMutes, setSessionMuted } from "./alerts/mutedSessions.ts";
import { isTokenRefused, loadToken, saveToken, socketProtocols } from "./auth.ts";
import {
  followSelection,
  selectDesk,
  selectTerminalDesk,
  type Selection,
} from "./control/selection.ts";
import {
  claimTerminal,
  linkMoves,
  moveKeys,
  unlinkedSessions,
  type LinkMove,
} from "./control/terminalLinks.ts";
import { reconnectDelayMs } from "./reconnect.ts";
import type { IdleActivity } from "./scene/idleActivity";
import type { TimeOfDayMode } from "./scene/lightingTheme";
import type { AgentSession, ServerMessage } from "./types";

const TIME_MODE_KEY = "deskloft.timeMode";
const SHOW_OFFLINE_KEY = "deskloft.showOffline";

function readStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore storage access restrictions
  }
}

function loadInitialTimeMode(): TimeOfDayMode {
  const saved = readStorage(TIME_MODE_KEY);
  if (saved === "auto" || saved === "day" || saved === "evening") {
    return saved;
  }
  return "auto";
}

function loadBool(key: string, fallback: boolean): boolean {
  const saved = readStorage(key);
  if (saved === "true") return true;
  if (saved === "false") return false;
  return fallback;
}

/** `missing` and `rejected` ask the user for a token. */
type TokenStatus = "ok" | "missing" | "rejected";

interface LabStoreState extends Selection {
  sessions: Record<string, AgentSession>;
  connected: boolean;
  /** When the connection was lost, in ms. `null` while connected, and before the first one. */
  lostAt: number | null;
  tokenStatus: TokenStatus;
  demoMode: boolean;
  timeMode: TimeOfDayMode;
  showOffline: boolean;
  hudVisible: boolean;
  idleOverrides: Record<string, IdleActivity>;
  selectSession: (sessionId: string | null) => void;
  /** Also brings back a hidden HUD, because the Inspector is a part of it. */
  openSession: (sessionId: string) => void;
  /** Selects the desk of a launched terminal now, or when it arrives. */
  selectTerminal: (terminalId: string) => void;
  applyMessage: (msg: ServerMessage) => void;
  setConnected: (connected: boolean) => void;
  setTokenStatus: (status: TokenStatus) => void;
  submitToken: (token: string) => void;
  setTimeMode: (mode: TimeOfDayMode) => void;
  toggleShowOffline: () => void;
  toggleHud: () => void;
  setIdleOverride: (sessionId: string, activity: IdleActivity | null) => void;
}

function reduceSessions(
  sessions: Record<string, AgentSession>,
  msg: ServerMessage
): Record<string, AgentSession> {
  if (msg.kind === "snapshot") {
    return Object.fromEntries(msg.sessions.map((s) => [s.sessionId, s]));
  }
  if (msg.kind === "session_upsert") return claimTerminal(sessions, msg.session);
  const remaining = { ...sessions };
  delete remaining[msg.session_id];
  return remaining;
}

/** Overrides that stay: moved along with their terminals, and none for `unlinked` sessions. */
function keptOverrides(
  overrides: Record<string, IdleActivity>,
  moves: LinkMove[],
  unlinked: string[],
  sessions: Record<string, AgentSession>
): Record<string, IdleActivity> {
  const moved = Object.entries(moveKeys(overrides, moves));
  return Object.fromEntries(moved.filter(([id]) => id in sessions && !unlinked.includes(id)));
}

export const useLabStore = create<LabStoreState>((set, get) => ({
  sessions: {},
  selectedSessionId: null,
  selectedTerminalId: null,
  awaitedTerminalId: null,
  selectionKey: null,
  connected: false,
  lostAt: null,
  tokenStatus: "ok",
  demoMode: false,
  timeMode: loadInitialTimeMode(),
  showOffline: loadBool(SHOW_OFFLINE_KEY, false),
  hudVisible: true,
  idleOverrides: {},

  selectSession: (sessionId) => set((s) => selectDesk(s.sessions, sessionId)),
  openSession: (sessionId) =>
    set((s) => ({ ...selectDesk(s.sessions, sessionId), hudVisible: true })),
  selectTerminal: (terminalId) =>
    set((s) => selectTerminalDesk(s.sessions, s, terminalId)),
  setConnected: (connected) =>
    set((s) => {
      if (connected) return { connected, lostAt: null };
      // Failed attempts to reconnect do not make the shown data any newer.
      return { connected, lostAt: s.connected ? Date.now() : s.lostAt };
    }),
  setTokenStatus: (tokenStatus) => set({ tokenStatus }),
  submitToken: (token) => {
    saveToken(token);
    set({ tokenStatus: "ok" });
  },
  setTimeMode: (timeMode) => {
    writeStorage(TIME_MODE_KEY, timeMode);
    set({ timeMode });
  },
  toggleShowOffline: () =>
    set((s) => {
      const next = !s.showOffline;
      writeStorage(SHOW_OFFLINE_KEY, String(next));
      return { showOffline: next };
    }),
  toggleHud: () => set((s) => ({ hudVisible: !s.hudVisible })),
  setIdleOverride: (sessionId, activity) =>
    set((s) => {
      const next = { ...s.idleOverrides };
      if (activity === null) {
        delete next[sessionId];
      } else {
        next[sessionId] = activity;
      }
      return { idleOverrides: next };
    }),

  applyMessage: (msg) => {
    const state = get();
    const sessions = reduceSessions(state.sessions, msg);
    const moves = linkMoves(state.sessions, sessions);
    const unlinked = unlinkedSessions(state.sessions, sessions, moves);
    const next = {
      sessions,
      idleOverrides: keptOverrides(state.idleOverrides, moves, unlinked, sessions),
      ...(msg.kind === "snapshot" ? { demoMode: msg.demo_mode } : {}),
      ...followSelection(state, sessions, msg),
    };
    // Before subscribers see the new sessions, so that an approval finds the right mutes.
    moveSessionMutes(moves);
    for (const sessionId of unlinked) setSessionMuted(sessionId, false);
    set(next);
  },
}));

/** Reconnects until the hub refuses the token, which `tokenStatus` then reports. */
export function connectLabSocket(): () => void {
  let closed = false;
  let socket: WebSocket | null = null;
  let retryTimer: number | null = null;
  let failedAttempts = 0;

  const retryOrAskForToken = async (token: string | null, wasOpen: boolean) => {
    const refused = !wasOpen && (await isTokenRefused(token));
    if (closed) return;
    if (refused) {
      useLabStore.getState().setTokenStatus(token ? "rejected" : "missing");
      return;
    }
    retryTimer = window.setTimeout(open, reconnectDelayMs(failedAttempts));
    failedAttempts += 1;
  };

  const open = () => {
    if (closed) return;
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const token = loadToken();
    let wasOpen = false;

    socket = new WebSocket(
      `${protocol}//${window.location.host}/ws`,
      socketProtocols(token)
    );
    socket.onopen = () => {
      wasOpen = true;
      failedAttempts = 0;
      useLabStore.getState().setConnected(true);
    };
    socket.onmessage = (event) => {
      try {
        const parsed = JSON.parse(event.data) as ServerMessage;
        useLabStore.getState().applyMessage(parsed);
      } catch {
        // Ignore malformed server frames
      }
    };
    socket.onclose = () => {
      useLabStore.getState().setConnected(false);
      if (!closed) void retryOrAskForToken(token, wasOpen);
    };
  };

  open();

  return () => {
    closed = true;
    if (retryTimer !== null) window.clearTimeout(retryTimer);
    socket?.close();
  };
}
