/**
 * The hub links a launched terminal to one session at a time, and moves that link from the
 * launch desk to the reported session, and after `/clear` on to the next one. These rules keep
 * what the client knows by session ID with the terminal.
 */
import type { AgentSession } from "../types.ts";

type Sessions = Record<string, AgentSession>;

export interface LinkMove {
  from: string;
  to: string;
}

/** Session ID of the desk that stands in until the launched agent reports activity. */
const LAUNCH_PREFIX = "launch:";

export const isLaunchDesk = (sessionId: string) => sessionId.startsWith(LAUNCH_PREFIX);

export const terminalOfLaunchDesk = (sessionId: string): string | undefined =>
  isLaunchDesk(sessionId) ? sessionId.slice(LAUNCH_PREFIX.length) || undefined : undefined;

/**
 * Applies that `upserted` is now the only holder of its terminal. The hub reports the end of
 * the previous link in a message of its own, which comes later.
 */
export function claimTerminal(sessions: Sessions, upserted: AgentSession): Sessions {
  const next = { ...sessions, [upserted.sessionId]: upserted };
  if (!upserted.terminalId) return next;
  for (const other of Object.values(sessions)) {
    const { sessionId, terminalId } = other;
    if (sessionId === upserted.sessionId || terminalId !== upserted.terminalId) continue;
    if (isLaunchDesk(sessionId)) delete next[sessionId];
    else next[sessionId] = endedByLink(other);
  }
  return next;
}

/**
 * A session that its agent has left for another one, as the hub reports it next: see `unlink`
 * in `src/desk.rs`. Without this it would count as one more live agent until then.
 */
function endedByLink(session: AgentSession): AgentSession {
  const { terminalId, terminalStatus, activeTool, pid, ...rest } = session;
  return { ...rest, controlMode: "readonly", state: "offline" };
}

/**
 * Sessions that lost their terminal without another session taking it over. The hub has found
 * that they are not the launched agent, so nothing of that agent may stay with them.
 */
export function unlinkedSessions(before: Sessions, after: Sessions, moves: LinkMove[]): string[] {
  const moved = new Set(moves.map((move) => move.from));
  return Object.values(before)
    .filter(({ sessionId: id, terminalId }) => terminalId && !moved.has(id))
    .map((session) => session.sessionId)
    .filter((id) => id in after && !after[id].terminalId);
}

/** The only session of each terminal; a terminal with several is left out. */
function holders(sessions: Sessions): Map<string, string> {
  const found = new Map<string, string[]>();
  for (const { sessionId, terminalId } of Object.values(sessions)) {
    if (terminalId) found.set(terminalId, [...(found.get(terminalId) ?? []), sessionId]);
  }
  return new Map(
    [...found].filter(([, ids]) => ids.length === 1).map(([terminal, ids]) => [terminal, ids[0]])
  );
}

/**
 * Links that went from one session to another. A launch desk that comes back is not one,
 * because the session that had the terminal turned out to be a different agent.
 */
export function linkMoves(before: Sessions, after: Sessions): LinkMove[] {
  const previous = holders(before);
  return [...holders(after)].flatMap(([terminalId, to]) => {
    const from = previous.get(terminalId);
    return from && from !== to && !isLaunchDesk(to) ? [{ from, to }] : [];
  });
}

/** `values` by session ID, with the value of each `from`, or its absence, moved to `to`. */
export function moveKeys<T>(values: Record<string, T>, moves: LinkMove[]): Record<string, T> {
  const next = { ...values };
  for (const { from, to } of moves) {
    delete next[from];
    delete next[to];
  }
  for (const { from, to } of moves) {
    if (from in values) next[to] = values[from];
  }
  return next;
}
