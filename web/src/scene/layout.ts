import type { AgentSession } from "../types.ts";
import {
  GROUP_ORDER,
  groupByMainAgent,
  groupOf,
  mostUrgent,
  type AgentGroup,
  type StateGroup,
} from "./agentGroups.ts";
import {
  deskPositionForIndex,
  MAX_DESKS,
  MAX_PODS_PER_DESK,
  roomForSlots,
  subagentPodPosition,
  type Room,
  type Vec3,
} from "./room.ts";

export interface SubagentPlacement {
  session: AgentSession;
  parentSessionId: string;
  parentPosition: Vec3;
  podPosition: Vec3;
}

export interface DeskPlacement {
  session: AgentSession;
  position: Vec3;
  /** Sub-agents for which there is no room at the desk. */
  withoutPod: AgentSession[];
}

export interface WaitingAgent {
  session: AgentSession;
  /** The session with the most urgent state: the agent itself or one of its sub-agents. */
  shown: AgentSession;
  subagents: AgentSession[];
}

/** Desk slot of each main agent, by session ID. */
export type DeskSlots = ReadonlyMap<string, number>;

export interface LoftLayout {
  /** Ordered by desk slot. */
  primaryDesks: DeskPlacement[];
  subagentPods: SubagentPlacement[];
  /** Main agents beyond the number of desks, most urgent first. */
  withoutDesk: WaitingAgent[];
  emptyDeskPositions: Vec3[];
  hiddenOfflineCount: number;
  slots: DeskSlots;
  room: Room;
}

const MIN_STANDBY_DESKS = 2;

export function cameraFocusForTarget(point: Vec3): {
  position: Vec3;
  target: Vec3;
} {
  return {
    position: [point[0] + 2.5, point[1] + 2.9, point[2] + 3.9],
    target: [point[0], point[1] + 0.9, point[2] + 0.1],
  };
}

/** Offline desks of launched terminals stay, so that the user can still reach the terminal. */
export function visibleSessions(sessions: AgentSession[], showOffline: boolean): AgentSession[] {
  if (showOffline) return sessions;
  return sessions.filter((s) => s.state !== "offline" || s.terminalId !== undefined);
}

/**
 * Places main agents at desks, their sub-agents at pods next to them, and empty standby desks
 * when there are no agents. Pass the previous slots so that agents keep their desks.
 */
export function computeLoftLayout(
  sessions: AgentSession[],
  showOffline: boolean,
  previousSlots: DeskSlots = new Map()
): LoftLayout {
  const visible = visibleSessions(sessions, showOffline);
  const agents = groupByMainAgent(visible);
  const seated = chooseSeated(agents, previousSlots);
  const slots = assignSlots(seated, previousSlots);
  const slotOf = (agent: AgentGroup) => slots.get(agent.main.sessionId) ?? 0;

  const primaryDesks: DeskPlacement[] = [];
  const subagentPods: SubagentPlacement[] = [];
  for (const agent of [...seated].sort((a, b) => slotOf(a) - slotOf(b))) {
    const position = deskPositionForIndex(slotOf(agent));
    const { withPod, withoutPod } = splitSubagents(agent);
    primaryDesks.push({ session: agent.main, position, withoutPod });
    withPod.forEach((session, index) => {
      subagentPods.push({
        session,
        parentSessionId: agent.main.sessionId,
        parentPosition: position,
        podPosition: subagentPodPosition(position, index),
      });
    });
  }

  return {
    primaryDesks,
    subagentPods,
    withoutDesk: agents
      .filter((agent) => !slots.has(agent.main.sessionId))
      .sort((a, b) => urgencyRank(a) - urgencyRank(b))
      .map(({ main, members }) => ({
        session: main,
        shown: mostUrgent(main, members),
        subagents: members.filter((s) => s !== main),
      })),
    emptyDeskPositions:
      primaryDesks.length === 0
        ? Array.from({ length: MIN_STANDBY_DESKS }, (_, i) => deskPositionForIndex(i))
        : [],
    hiddenOfflineCount: sessions.length - visible.length,
    slots,
    room: roomForSlots(Math.max(-1, ...slots.values())),
  };
}

/** Rank of the most urgent state among the agent and its sub-agents; 0 is the most urgent. */
function urgencyRank({ members }: AgentGroup): number {
  return Math.min(...members.map((s) => GROUP_ORDER.indexOf(groupOf(s.state))));
}

/** With too few desks, urgent agents go first. Among equals, those with a desk keep it. */
function chooseSeated(agents: AgentGroup[], previousSlots: DeskSlots): AgentGroup[] {
  if (agents.length <= MAX_DESKS) return agents;
  const hadDesk = (agent: AgentGroup) => (previousSlots.has(agent.main.sessionId) ? 0 : 1);
  const chosen = new Set(
    [...agents]
      .sort((a, b) => urgencyRank(a) - urgencyRank(b) || hadDesk(a) - hadDesk(b))
      .slice(0, MAX_DESKS)
  );
  return agents.filter((agent) => chosen.has(agent));
}

/**
 * Agents keep their slot and new ones take the lowest free slot. Idle agents, who are in the
 * lounge anyway, also move to a lower slot when fewer desks are needed, so the room can shrink.
 */
function assignSlots(seated: AgentGroup[], previousSlots: DeskSlots): DeskSlots {
  const idleRank = GROUP_ORDER.indexOf("idle" satisfies StateGroup);
  const slots = new Map<string, number>();
  for (const agent of seated) {
    const previous = previousSlots.get(agent.main.sessionId);
    if (previous === undefined) continue;
    const canMove = urgencyRank(agent) >= idleRank;
    if (!canMove || previous < seated.length) slots.set(agent.main.sessionId, previous);
  }

  const taken = new Set(slots.values());
  let next = 0;
  for (const agent of seated) {
    if (slots.has(agent.main.sessionId)) continue;
    while (taken.has(next)) next += 1;
    slots.set(agent.main.sessionId, next);
    taken.add(next);
  }
  return slots;
}

function splitSubagents({ main, members }: AgentGroup) {
  const subagents = members.filter((s) => s !== main);
  if (subagents.length <= MAX_PODS_PER_DESK) return { withPod: subagents, withoutPod: [] };
  const rank = (s: AgentSession) => GROUP_ORDER.indexOf(groupOf(s.state));
  const ordered = [...subagents].sort((a, b) => rank(a) - rank(b));
  return {
    withPod: ordered.slice(0, MAX_PODS_PER_DESK),
    withoutPod: ordered.slice(MAX_PODS_PER_DESK),
  };
}
