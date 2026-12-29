import type { AgentSession } from "../types";

type Sessions = Record<string, AgentSession>;

export interface AttentionCallbacks {
  onAlert: (session: AgentSession) => void;
  onResolved: (sessionId: string) => void;
  isMuted?: (sessionId: string) => boolean;
}

export interface AttentionTracker {
  update: (sessions: Sessions) => void;
  dispose: () => void;
}

export const ALERT_GRACE_MS = 1500;

/**
 * Watches session updates and reports each approval that stays unanswered past the
 * grace period, which filters out requests that are approved automatically.
 * The first update only seeds the baseline, so opening the page is silent.
 */
export function createAttentionTracker({
  onAlert,
  onResolved,
  isMuted,
}: AttentionCallbacks): AttentionTracker {
  let latest: Sessions | null = null;
  const pending = new Map<string, ReturnType<typeof setTimeout>>();
  const alerted = new Set<string>();

  const fire = (sessionId: string) => {
    pending.delete(sessionId);
    if (isMuted?.(sessionId)) return;
    const session = latest?.[sessionId];
    if (!session) return;
    alerted.add(sessionId);
    onAlert(session);
  };

  const settle = (sessions: Sessions) => {
    for (const [sessionId, timer] of pending) {
      if (isWaiting(sessions[sessionId])) continue;
      clearTimeout(timer);
      pending.delete(sessionId);
    }
    for (const sessionId of [...alerted]) {
      if (isWaiting(sessions[sessionId])) continue;
      alerted.delete(sessionId);
      onResolved(sessionId);
    }
  };

  return {
    update: (sessions) => {
      const previous = latest;
      latest = sessions;
      if (!previous) return;

      settle(sessions);
      for (const session of Object.values(sessions)) {
        const { sessionId } = session;
        if (!isWaiting(session) || isWaiting(previous[sessionId])) continue;
        pending.set(
          sessionId,
          setTimeout(() => fire(sessionId), ALERT_GRACE_MS)
        );
      }
    },
    dispose: () => {
      for (const timer of pending.values()) clearTimeout(timer);
      pending.clear();
    },
  };
}

function isWaiting(session: AgentSession | undefined): boolean {
  return session?.state === "waiting_approval";
}

export function describeAlert(session: AgentSession): {
  title: string;
  body: string;
} {
  const project = session.workspacePath.split("/").pop() || session.hostId;
  const action = [session.activeTool, session.activeTarget]
    .filter(Boolean)
    .join(": ");
  return {
    title: `${session.displayName} needs approval`,
    body: [project, action].filter(Boolean).join(" · "),
  };
}
