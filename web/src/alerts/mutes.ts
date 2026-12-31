/**
 * Which mutes apply while the hub moves terminals between sessions. Pure: no storage.
 *
 * A mute of a launched agent belongs to its terminal and applies to the session that has it.
 * While only the launch desk has the terminal, the hub either has not linked the session again
 * yet or has found that it is another agent. Both look the same, so the mute is paused: alerts
 * sound, and it applies again only if the same session gets the terminal back. While no desk
 * has the terminal, nothing speaks against the session, so the mute stays.
 */
import { isLaunchDesk, terminalOfLaunchDesk } from "../control/terminalLinks.ts";
import type { AgentSession } from "../types.ts";

type Sessions = Record<string, AgentSession>;

export interface Mute {
  sessionId: string;
  /** Terminal that the session had. Missing for sessions that were not launched here. */
  terminalId?: string;
  /** Kept only for the case that the session gets its terminal back. */
  paused?: true;
}

/** `null` if `value` is not a mute. Earlier versions stored only the session ID. */
export function parseMute(value: unknown): Mute | null {
  if (typeof value === "string") return value ? newMute(value) : null;
  if (typeof value !== "object" || value === null) return null;
  const { sessionId, terminalId, paused } = value as Record<string, unknown>;
  if (typeof sessionId !== "string" || !sessionId) return null;
  if (terminalId !== undefined && (typeof terminalId !== "string" || !terminalId)) return null;
  if (paused !== undefined && typeof paused !== "boolean") return null;
  return { ...newMute(sessionId, terminalId), ...(paused ? { paused } : {}) };
}

export function newMute(sessionId: string, terminalId?: string): Mute {
  const terminal = terminalId ?? terminalOfLaunchDesk(sessionId);
  return terminal ? { sessionId, terminalId: terminal } : { sessionId };
}

export const mutedIds = (mutes: Mute[]): Set<string> =>
  new Set(mutes.filter((mute) => !mute.paused).map((mute) => mute.sessionId));

/** The mutes without those of the session and of its terminal, also paused ones. */
export function withoutMute(mutes: Mute[], { sessionId, terminalId }: Mute): Mute[] {
  return mutes.filter(
    (mute) =>
      mute.sessionId !== sessionId && (!terminalId || mute.terminalId !== terminalId)
  );
}

/**
 * The mutes after `before` became `after`. `isLive` says that this was a single message and not
 * a snapshot, which can come from a restarted hub that does not know the links yet.
 */
export function mutesAfter(
  mutes: Mute[],
  before: Sessions,
  after: Sessions,
  isLive: boolean
): Mute[] {
  const followed = mutes.flatMap((mute) => {
    const next = mute.terminalId
      ? followTerminal(mute, mute.terminalId, before, after, isLive)
      : adoptTerminal(mute, before, after);
    return next ? [next] : [];
  });
  // Two mutes can end at one session, for example if it was muted before it got the terminal.
  const bySession = new Map<string, Mute>();
  for (const mute of followed) {
    const other = bySession.get(mute.sessionId);
    if (!other || other.paused) bySession.set(mute.sessionId, mute);
  }
  return [...bySession.values()];
}

function followTerminal(
  mute: Mute,
  terminalId: string,
  before: Sessions,
  after: Sessions,
  isLive: boolean
): Mute | null {
  const { sessionId } = mute;
  const holders = holdersOf(after, terminalId);
  const reported = holders.filter((id) => !isLaunchDesk(id));
  if (reported.includes(sessionId)) return newMute(sessionId, terminalId);
  if (reported.length === 1) return mute.paused ? null : newMute(reported[0], terminalId);
  if (holders.includes(sessionId)) return mute;
  // Another launched agent has resumed the session.
  if (after[sessionId]?.terminalId) return null;
  const isReleased = isLive && isReleasedNow(sessionId, terminalId, before, after);
  const hasOnlyLaunchDesk = holders.length > 0 && reported.length === 0;
  return hasOnlyLaunchDesk || isReleased ? { ...mute, paused: true } : mute;
}

/**
 * Whether the session goes on without its terminal. One whose agent went on to another session
 * is offline instead, and the message about that other session may still come.
 */
function isReleasedNow(
  sessionId: string,
  terminalId: string,
  before: Sessions,
  after: Sessions
): boolean {
  const session = after[sessionId];
  return (
    before[sessionId]?.terminalId === terminalId &&
    session !== undefined &&
    session.state !== "offline"
  );
}

/** An unmuted session that hands over its terminal also clears the mute of the next one. */
function adoptTerminal(mute: Mute, before: Sessions, after: Sessions): Mute | null {
  const { sessionId } = mute;
  const terminalId = after[sessionId]?.terminalId;
  if (!terminalId) return mute;
  const previous = holdersOf(before, terminalId).filter((id) => !isLaunchDesk(id));
  const isHandedOver = previous.length > 0 && !previous.includes(sessionId);
  return isHandedOver ? null : newMute(sessionId, terminalId);
}

function holdersOf(sessions: Sessions, terminalId: string): string[] {
  return Object.values(sessions)
    .filter((session) => session.terminalId === terminalId)
    .map((session) => session.sessionId);
}
