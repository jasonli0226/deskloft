import type { ActivityState, AgentSession } from "../types";
import { AGENT_KIND_LABEL } from "../inspector/inspectorData.ts";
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
  /** The agent and its project. */
  title: string | null;
  task: string | null;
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

const SEPARATOR = " · ";

/** The agent and the last folder of its workspace. */
export function titleOf(session: AgentSession): string {
  // The display name of a sub-agent is its type, which `taskOf` uses.
  const agent = session.parentSessionId
    ? AGENT_KIND_LABEL[session.agentKind]
    : session.displayName;
  const project = session.workspacePath.split("/").filter(Boolean).at(-1);
  return [agent, project].filter(Boolean).join(SEPARATOR);
}

/** What tells agents in the same project apart: the task, or else the next best thing. */
export function taskOf(session: AgentSession): string | null {
  const fallback = session.parentSessionId ? session.displayName : session.gitBranch;
  return session.taskName || fallback || null;
}

/** Agent, project and task in one line. */
export function fullName(session: AgentSession): string {
  return [titleOf(session), taskOf(session)].filter(Boolean).join(SEPARATOR);
}

/** Everything about agents that need the user or are selected, and less about the others. */
export function describeDeskLabel(
  session: AgentSession,
  { selected, crowded, idleStatus }: DeskLabelOptions
): DeskLabelModel {
  const isSubagent = Boolean(session.parentSessionId);
  const mark = isSubagent ? "↳ " : "";
  const title = `${mark}${titleOf(session)}`;
  const task = taskOf(session);
  const isIdle = session.state === "idle";
  const status = isUnconfirmed(session)
    ? "may need approval"
    : (isIdle && idleStatus) || STATUS[session.state];
  const tool = [session.activeTool, session.activeTarget].filter(Boolean).join(" · ");
  const activity = isIdle ? null : tool || null;

  if (selected || isUrgent(session)) return { title, task, status, activity };
  // The border still shows the state by color.
  if (crowded) {
    // The parent sits next to its sub-agents and shows the project.
    const names = isSubagent ? { title: null, task: task && `${mark}${task}` } : { title, task };
    return { ...names, status: null, activity: null };
  }
  return { title, task, status, activity: isSubagent ? null : activity };
}
