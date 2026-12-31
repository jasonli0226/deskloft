import { urgentSince } from "../scene/agentGroups.ts";
import { labelName } from "../scene/deskLabelModel.ts";
import type { AgentSession } from "../types.ts";

/** An agent that asks again counts as a new approval. */
function approvalKey(session: AgentSession): string {
  return `${session.sessionId} ${urgentSince(session)}`;
}

function describe(session: AgentSession): string {
  const tool = [session.activeTool, session.activeTarget].filter(Boolean).join(" ");
  return `${labelName(session)} needs approval${tool ? `: ${tool}` : ""}.`;
}

/** Text for the approvals that were not there before, or `null`, and the approvals to keep. */
export function announceApprovals(
  approvals: AgentSession[],
  known: ReadonlySet<string>
): { text: string | null; known: ReadonlySet<string> } {
  const added = approvals.filter((session) => !known.has(approvalKey(session)));
  return {
    text: added.length > 0 ? added.map(describe).join(" ") : null,
    known: new Set(approvals.map(approvalKey)),
  };
}
