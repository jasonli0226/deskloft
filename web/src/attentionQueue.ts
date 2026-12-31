import { compareUrgency, groupOf } from "./scene/agentGroups.ts";
import type { AgentSession } from "./types";

/** The same as in `index.html`. */
const APP_TITLE = "DeskLoft — 3D Agent Workspace";

export interface AttentionQueue {
  /** Agents that wait for the user, the longest wait first. */
  approvals: AgentSession[];
  /** Agents that failed, the oldest error first. They often go on by themselves. */
  errors: AgentSession[];
}

export function attentionQueue(sessions: AgentSession[]): AttentionQueue {
  const ofGroup = (group: "approval" | "error") =>
    sessions.filter((s) => groupOf(s.state) === group).sort(compareUrgency);
  return { approvals: ofGroup("approval"), errors: ofGroup("error") };
}

/** The agent after the selected one, or the first one. Starts again after the last. */
export function nextInQueue(queue: AgentSession[], selectedId: string | null): string | null {
  const next = queue.findIndex((s) => s.sessionId === selectedId) + 1;
  return queue[next % queue.length]?.sessionId ?? null;
}

/** Leaves out agents that wait for the user or failed. */
export function countWorking(sessions: AgentSession[]): number {
  return sessions.filter((s) => groupOf(s.state) === "working").length;
}

export function describeApprovals(count: number): string {
  return count === 1 ? "1 needs approval" : `${count} need approval`;
}

export function describeErrors(count: number): string {
  return count === 1 ? "1 error" : `${count} errors`;
}

/** Browsers cut long titles, so what the user must know comes first. */
export function pageTitle(approvalCount: number, connectionLost: boolean): string {
  // The count is out of date without a connection.
  if (connectionLost) return `Hub lost · ${APP_TITLE}`;
  return approvalCount > 0 ? `(${approvalCount}) ${APP_TITLE}` : APP_TITLE;
}
