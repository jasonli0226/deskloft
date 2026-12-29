import { create } from "zustand";
import type { AgentSession, ServerMessage } from "./types";

interface LabStoreState {
  sessions: Record<string, AgentSession>;
  selectedSessionId: string | null;
  connected: boolean;
  demoMode: boolean;
  selectSession: (sessionId: string | null) => void;
  applyMessage: (msg: ServerMessage) => void;
  setConnected: (connected: boolean) => void;
}

export const useLabStore = create<LabStoreState>((set) => ({
  sessions: {},
  selectedSessionId: null,
  connected: false,
  demoMode: false,

  selectSession: (sessionId) => set({ selectedSessionId: sessionId }),
  setConnected: (connected) => set({ connected }),

  applyMessage: (msg) =>
    set((state) => {
      if (msg.kind === "snapshot") {
        const next: Record<string, AgentSession> = {};
        for (const session of msg.sessions) {
          next[session.sessionId] = session;
        }
        return { sessions: next, demoMode: msg.demo_mode };
      }

      if (msg.kind === "session_upsert") {
        return {
          sessions: {
            ...state.sessions,
            [msg.session.sessionId]: msg.session,
          },
        };
      }

      const remaining = { ...state.sessions };
      delete remaining[msg.session_id];
      return {
        sessions: remaining,
        selectedSessionId:
          state.selectedSessionId === msg.session_id
            ? null
            : state.selectedSessionId,
      };
    }),
}));

export function connectLabSocket(): () => void {
  let closed = false;
  let socket: WebSocket | null = null;
  let retryTimer: number | null = null;

  const open = () => {
    if (closed) return;
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const params = new URLSearchParams(window.location.search);
    const token = params.get("token");
    const query = token ? `?token=${encodeURIComponent(token)}` : "";
    const url = `${protocol}//${window.location.host}/ws${query}`;

    socket = new WebSocket(url);
    socket.onopen = () => useLabStore.getState().setConnected(true);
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
      if (!closed) {
        retryTimer = window.setTimeout(open, 1500);
      }
    };
  };

  open();

  return () => {
    closed = true;
    if (retryTimer !== null) window.clearTimeout(retryTimer);
    socket?.close();
  };
}
