import type { AgentKind, AgentSession, ActivityState } from "../types";

export type BoardGroup = "approval" | "error" | "working" | "idle";

export interface BoardRow {
  sessionId: string;
  name: string;
  agentKind: AgentKind;
  repo: string;
  group: BoardGroup;
  state: ActivityState;
  /** Waiting time of an urgent agent, or the active sub-agents of a working one. */
  trailing: string;
}

export interface WallBoardModel {
  counts: { group: BoardGroup; count: number }[];
  rows: BoardRow[];
  hiddenCount: number;
}

export const MAX_BOARD_ROWS = 4;

const GROUP_ORDER: BoardGroup[] = ["approval", "error", "working", "idle"];
const MINUTE_MS = 60_000;
const MINUTES_PER_HOUR = 60;

/** Decides what the wall screen shows: one row per main agent, most urgent first. */
export function buildWallBoard(sessions: AgentSession[], nowMs: number): WallBoardModel {
  const agents = groupByMainAgent(sessions.filter((s) => s.state !== "offline"))
    .map(({ main, members }) => ({ main, shown: mostUrgent(main, members) }))
    .sort(
      (a, b) =>
        compareUrgency(a.shown, b.shown) ||
        Date.parse(a.main.startedAt) - Date.parse(b.main.startedAt) ||
        a.main.sessionId.localeCompare(b.main.sessionId)
    );

  return {
    counts: GROUP_ORDER.map((group) => ({
      group,
      count: agents.filter(({ shown }) => groupOf(shown.state) === group).length,
    })).filter(({ count }) => count > 0),
    rows: agents.slice(0, MAX_BOARD_ROWS).map(({ main, shown }) => toRow(main, shown, nowMs)),
    hiddenCount: Math.max(0, agents.length - MAX_BOARD_ROWS),
  };
}

function groupOf(state: ActivityState): BoardGroup {
  if (state === "waiting_approval") return "approval";
  if (state === "error") return "error";
  return state === "idle" ? "idle" : "working";
}

function isUrgent(session: AgentSession): boolean {
  const group = groupOf(session.state);
  return group === "approval" || group === "error";
}

/** Orders by group. Within urgent groups, the longest wait comes first. */
function compareUrgency(a: AgentSession, b: AgentSession): number {
  const byGroup =
    GROUP_ORDER.indexOf(groupOf(a.state)) - GROUP_ORDER.indexOf(groupOf(b.state));
  if (byGroup !== 0 || !isUrgent(a)) return byGroup;
  return Date.parse(a.lastEventAt) - Date.parse(b.lastEventAt);
}

/** The session whose state the row shows: the main agent, unless a sub-agent is more urgent. */
function mostUrgent(main: AgentSession, members: AgentSession[]): AgentSession {
  return [main, ...members.filter(isUrgent)].sort(compareUrgency)[0];
}

function groupByMainAgent(live: AgentSession[]) {
  const byId = new Map(live.map((s) => [s.sessionId, s]));
  const members = new Map<string, AgentSession[]>();
  for (const session of live) {
    const mainId = findMainId(session, byId);
    members.set(mainId, [...(members.get(mainId) ?? []), session]);
  }
  return live
    .filter((s) => members.has(s.sessionId))
    .map((main) => ({ main, members: members.get(main.sessionId) ?? [] }));
}

/** Follows live parents upwards. A parent loop, which only bad data has, yields its lowest ID. */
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

function toRow(main: AgentSession, shown: AgentSession, nowMs: number): BoardRow {
  const group = groupOf(shown.state);
  const subagents = main.metrics.activeSubagents;
  let trailing = "";
  if (isUrgent(shown)) {
    trailing = formatWait(nowMs - Date.parse(shown.lastEventAt));
  } else if (group === "working" && subagents > 0) {
    trailing = `+${subagents}`;
  }
  return {
    sessionId: main.sessionId,
    name: main.displayName,
    agentKind: main.agentKind,
    repo: main.workspacePath.split("/").filter(Boolean).at(-1) ?? "",
    group,
    state: shown.state,
    trailing,
  };
}

function formatWait(elapsedMs: number): string {
  const minutes = Math.floor(elapsedMs / MINUTE_MS);
  // The clock of a remote host can be ahead, which makes the wait negative.
  if (minutes < 1) return "<1m";
  if (minutes < MINUTES_PER_HOUR) return `${minutes}m`;
  return `${Math.floor(minutes / MINUTES_PER_HOUR)}h`;
}
