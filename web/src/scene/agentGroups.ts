import type { ActivityState, AgentSession } from "../types";

/** Groups of states, most urgent first. */
export type StateGroup = "approval" | "error" | "working" | "idle" | "offline";

export interface AgentGroup {
  main: AgentSession;
  /** The main agent and all its sub-agents, at any depth. */
  members: AgentSession[];
}

export const GROUP_ORDER: StateGroup[] = ["approval", "error", "working", "idle", "offline"];

export function groupOf(state: ActivityState): StateGroup {
  if (state === "waiting_approval") return "approval";
  if (state === "error") return "error";
  return state === "idle" || state === "offline" ? state : "working";
}

export function isUrgent(session: AgentSession): boolean {
  const group = groupOf(session.state);
  return group === "approval" || group === "error";
}

/**
 * When the agent began to wait for the user, or failed. Heartbeats and parallel tool calls move
 * `lastEventAt` on, so that would make a long wait look short.
 */
export function urgentSince(session: AgentSession): string {
  if (session.approval) return session.approval.since;
  const items = session.recentActivity.filter((item) => item.state === session.state);
  return items.at(-1)?.timestamp ?? session.lastEventAt;
}

/** Whether the agent may be gone, so that nobody waits for an answer any more. */
export function isUnconfirmed(session: AgentSession): boolean {
  return session.state === "waiting_approval" && session.approval?.unconfirmed === true;
}

/**
 * Orders by group. Within urgent groups, the longest wait comes first, but approvals of agents
 * that may be gone come after the others.
 */
export function compareUrgency(a: AgentSession, b: AgentSession): number {
  const byGroup =
    GROUP_ORDER.indexOf(groupOf(a.state)) - GROUP_ORDER.indexOf(groupOf(b.state));
  if (byGroup !== 0 || !isUrgent(a)) return byGroup;
  const byDoubt = Number(isUnconfirmed(a)) - Number(isUnconfirmed(b));
  if (byDoubt !== 0) return byDoubt;
  return Date.parse(urgentSince(a)) - Date.parse(urgentSince(b));
}

/** The session whose state the row shows: the main agent, unless a sub-agent is more urgent. */
export function mostUrgent(main: AgentSession, members: AgentSession[]): AgentSession {
  return [main, ...members.filter(isUrgent)].sort(compareUrgency)[0];
}

export function groupByMainAgent(sessions: AgentSession[]): AgentGroup[] {
  const byId = new Map(sessions.map((s) => [s.sessionId, s]));
  const members = new Map<string, AgentSession[]>();
  for (const session of sessions) {
    const mainId = findMainId(session, byId);
    members.set(mainId, [...(members.get(mainId) ?? []), session]);
  }
  return sessions
    .filter((s) => members.has(s.sessionId))
    .map((main) => ({ main, members: members.get(main.sessionId) ?? [] }));
}

/** Follows known parents upwards. A parent loop, which only bad data has, yields its lowest ID. */
function findMainId(session: AgentSession, byId: Map<string, AgentSession>): string {
  const path = [session.sessionId];
  let current = session;
  while (current.parentSessionId) {
    const parent = byId.get(current.parentSessionId);
    if (!parent) break;
    const seenAt = path.indexOf(parent.sessionId);
    if (seenAt >= 0) return path.slice(seenAt).sort()[0];
    path.push(parent.sessionId);
    current = parent;
  }
  return current.sessionId;
}

