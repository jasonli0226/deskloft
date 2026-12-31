import { taskOf, titleOf } from "./scene/deskLabelModel.ts";
import type { LoftLayout, WaitingAgent } from "./scene/layout.ts";
import type { ActivityState, AgentSession } from "./types.ts";

export interface AgentRow {
  sessionId: string;
  name: string;
  detail: string;
  state: ActivityState;
  isSubagent: boolean;
}

function toRow(session: AgentSession, isSubagent: boolean): AgentRow {
  const task = taskOf(session);
  return {
    sessionId: session.sessionId,
    name: titleOf(session),
    detail: (isSubagent ? [task] : [task, session.workspacePath]).filter(Boolean).join(" · "),
    state: session.state,
    isSubagent,
  };
}

/** All agents in the loft in the order of the desks, each followed by its sub-agents. */
export function allAgentRows(layout: LoftLayout): AgentRow[] {
  const atDesks = layout.primaryDesks.map(({ session, withoutPod }) => ({
    session,
    subagents: [
      ...layout.subagentPods
        .filter((pod) => pod.parentSessionId === session.sessionId)
        .map((pod) => pod.session),
      ...withoutPod,
    ],
  }));
  return [...atDesks, ...layout.withoutDesk].flatMap(({ session, subagents }) => [
    toRow(session, false),
    ...subagents.map((subagent) => toRow(subagent, true)),
  ]);
}

/** Main agents without a desk, with the state of the member that needs the user most. */
export function waitingAgentRows(agents: WaitingAgent[]): AgentRow[] {
  return agents.map(({ session, shown }) => ({ ...toRow(session, false), state: shown.state }));
}
