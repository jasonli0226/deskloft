import type { AgentKind, AgentSession, ActivityState } from "../types";
import {
  compareUrgency,
  GROUP_ORDER,
  groupByMainAgent,
  groupOf,
  isUrgent,
  mostUrgent,
  urgentSince,
  type StateGroup,
} from "./agentGroups.ts";

export interface BoardRow {
  sessionId: string;
  name: string;
  agentKind: AgentKind;
  repo: string;
  group: StateGroup;
  state: ActivityState;
  /** Waiting time of an urgent agent, or the active sub-agents of a working one. */
  trailing: string;
}

export interface WallBoardModel {
  counts: { group: StateGroup; count: number }[];
  rows: BoardRow[];
  hiddenCount: number;
}

export const MAX_BOARD_ROWS = 4;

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

function toRow(main: AgentSession, shown: AgentSession, nowMs: number): BoardRow {
  const group = groupOf(shown.state);
  const subagents = main.metrics.activeSubagents;
  let trailing = "";
  if (isUrgent(shown)) {
    trailing = formatWait(nowMs - Date.parse(urgentSince(shown)));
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
