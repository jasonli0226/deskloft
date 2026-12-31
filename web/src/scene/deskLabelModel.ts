import type { ActivityState, AgentSession } from "../types";
import { isUnconfirmed, isUrgent } from "./agentGroups.ts";

/** With more main agents than this, labels of agents that need nothing get shorter. */
export const CROWDED_ABOVE = 6;

const STATUS: Record<ActivityState, string> = {
  offline: "offline",
  idle: "idle",
  thinking: "thinking",
  reading: "reading",
  coding: "coding",
  terminal: "running",
  browsing: "browsing",
  waiting_approval: "needs approval",
  error: "error",
};

export interface DeskLabelModel {
  /** The project of a main agent, or the name of a sub-agent. `null` leaves only the dot. */
  title: string | null;
  status: string | null;
  /** The tool and its target. */
  activity: string | null;
}

export interface DeskLabelOptions {
  selected: boolean;
  crowded: boolean;
  /** What an idle agent does in the lounge. */
  idleStatus?: string;
}

/** The last folder of the workspace, which tells agents of the same kind apart. */
export function projectName(session: AgentSession): string {
  return session.workspacePath.split("/").filter(Boolean).at(-1) ?? session.displayName;
}

/** Sub-agents share the project of their parent, so they go by their own name. */
export function labelName(session: AgentSession): string {
  return session.parentSessionId ? session.displayName : projectName(session);
}

/** Everything about agents that need the user or are selected, and less about the others. */
export function describeDeskLabel(
  session: AgentSession,
  { selected, crowded, idleStatus }: DeskLabelOptions
): DeskLabelModel {
  const isSubagent = Boolean(session.parentSessionId);
  const title = `${isSubagent ? "↳ " : ""}${labelName(session)}`;
  const isIdle = session.state === "idle";
  const status = isUnconfirmed(session)
    ? "may need approval"
    : (isIdle && idleStatus) || STATUS[session.state];
  const tool = [session.activeTool, session.activeTarget].filter(Boolean).join(" · ");
  const activity = isIdle ? null : tool || null;

  if (selected || isUrgent(session)) return { title, status, activity };
  // The border still shows the state by color.
  if (crowded) return { title: isSubagent ? null : title, status: null, activity: null };
  return { title, status, activity: isSubagent ? null : activity };
}
