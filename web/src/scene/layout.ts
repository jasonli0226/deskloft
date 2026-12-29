import type { AgentSession } from "../types.ts";

export type Vec3 = [number, number, number];

export interface SubagentPlacement {
  session: AgentSession;
  parentSessionId: string;
  parentPosition: Vec3;
  podPosition: Vec3;
}

export interface DeskPlacement {
  session: AgentSession;
  position: Vec3;
}

export interface LoftLayout {
  primaryDesks: DeskPlacement[];
  subagentPods: SubagentPlacement[];
  emptyDeskPositions: Vec3[];
  hiddenOfflineCount: number;
}

export const OVERVIEW_CAMERA_POS: Vec3 = [5.4, 5.4, 8.6];
export const OVERVIEW_CAMERA_TARGET: Vec3 = [0.25, 0.8, -0.25];
const MIN_STANDBY_DESKS = 2;

export function deskPositionForIndex(index: number): Vec3 {
  const cols = 2;
  const col = index % cols;
  const row = Math.floor(index / cols);
  const staggerX = row % 2 === 1 ? 0.35 : 0;
  const x = (col - 0.5) * 3.55 - 1.65 + staggerX;
  const z = (row - 0.5) * 3.45 - 0.1;
  return [x, 0, z];
}

/**
 * Places compact sub-agent hot-desk pods along the outer/rear side of the parent desk
 * so they remain visually linked without overlapping adjacent primary workstations.
 */
export function subagentPodPosition(parentPos: Vec3, childIndex: number): Vec3 {
  const side = parentPos[0] < -1.5 ? -1 : 1;
  const offsets: Vec3[] = [
    [side * 1.42, 0, -0.58],
    [side * 1.42, 0, 0.52],
    [0, 0, -1.28],
    [side * 1.95, 0, -0.04],
  ];
  const offset = offsets[childIndex % offsets.length];
  const ring = Math.floor(childIndex / offsets.length);
  return [
    parentPos[0] + offset[0] + side * ring * 0.65,
    0,
    parentPos[2] + offset[2],
  ];
}

export function cameraFocusForTarget(point: Vec3): {
  position: Vec3;
  target: Vec3;
} {
  return {
    position: [point[0] + 2.5, point[1] + 2.9, point[2] + 3.9],
    target: [point[0], point[1] + 0.9, point[2] + 0.1],
  };
}

/**
 * Organizes sessions into primary desks, parent-linked sub-agent hot-desks,
 * and empty standby desks when the loft has no active primary agents.
 */
export function computeLoftLayout(
  sessions: AgentSession[],
  showOffline: boolean
): LoftLayout {
  let hiddenOfflineCount = 0;
  const visible: AgentSession[] = [];

  for (const session of sessions) {
    if (!showOffline && session.state === "offline") {
      hiddenOfflineCount += 1;
      continue;
    }
    visible.push(session);
  }

  const visibleIds = new Set(visible.map((s) => s.sessionId));
  const primaries: AgentSession[] = [];
  const childrenByParent = new Map<string, AgentSession[]>();

  for (const session of visible) {
    if (session.parentSessionId && visibleIds.has(session.parentSessionId)) {
      const list = childrenByParent.get(session.parentSessionId) ?? [];
      list.push(session);
      childrenByParent.set(session.parentSessionId, list);
    } else {
      primaries.push(session);
    }
  }

  const primaryDesks: DeskPlacement[] = primaries.map((session, idx) => ({
    session,
    position: deskPositionForIndex(idx),
  }));

  const subagentPods: SubagentPlacement[] = [];
  for (const desk of primaryDesks) {
    const children = childrenByParent.get(desk.session.sessionId) ?? [];
    children.forEach((child, childIdx) => {
      subagentPods.push({
        session: child,
        parentSessionId: desk.session.sessionId,
        parentPosition: desk.position,
        podPosition: subagentPodPosition(desk.position, childIdx),
      });
    });
  }

  const emptyDeskPositions: Vec3[] = [];
  if (primaryDesks.length === 0) {
    for (let i = 0; i < MIN_STANDBY_DESKS; i += 1) {
      emptyDeskPositions.push(deskPositionForIndex(i));
    }
  }

  return {
    primaryDesks,
    subagentPods,
    emptyDeskPositions,
    hiddenOfflineCount,
  };
}
