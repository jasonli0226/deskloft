import type {
  ActivityLogItem,
  ActivityState,
  AgentKind,
  AgentSession,
} from "../types.ts";
import { isUnconfirmed, urgentSince } from "../scene/agentGroups.ts";

export const INSPECTOR_MIN_WIDTH = 380;
export const INSPECTOR_DEFAULT_WIDTH = 480;
export const INSPECTOR_WIDE_WIDTH = 700;
export const INSPECTOR_MAX_WIDTH = 780;

export const AGENT_KIND_LABEL: Record<AgentKind, string> = {
  "claude-code": "Claude Code",
  codex: "Codex CLI",
  antigravity: "Antigravity",
  "pi-agent": "Pi Agent",
  jas: "jas",
  custom: "Custom",
};

export const STATE_LABEL: Record<ActivityState, string> = {
  offline: "Offline",
  idle: "Idle in lounge",
  thinking: "Thinking",
  reading: "Reading",
  coding: "Coding",
  terminal: "Terminal",
  browsing: "Browsing",
  waiting_approval: "Waiting approval",
  error: "Error",
};

export interface StateBreakdownSegment {
  state: ActivityState;
  count: number;
  pct: number;
}

export interface RecentTargetItem {
  target: string;
  toolName?: string;
  state: ActivityState;
  timestamp: string;
  count: number;
}

export type FocusBannerTone = "approval" | "error" | "active" | "idle" | "offline";

export interface FocusBannerModel {
  tone: FocusBannerTone;
  headline: string;
  toolLabel: string | null;
  detail: string | null;
  /** Reason of the latest error, only while the session is in `error`. */
  errorReason: string | null;
  /** Only while the session waits for approval. */
  approval: ApprovalBannerModel | null;
}

export interface ApprovalBannerModel {
  description: string | null;
  /** The whole command, or `null` if the hub did not send it. */
  command: string | null;
  since: string;
  /** Where to answer, or `null` if the Control tab has the terminal of the agent. */
  answerIn: string | null;
  /** Why the approval may be out of date. */
  doubt: string | null;
}

export const UNCONFIRMED_APPROVAL =
  "The agent has been silent for a while, and DeskLoft cannot check whether it still runs. If it has ended, dismiss this desk.";

function whereToAnswer(session: AgentSession, parent: AgentSession | null): string | null {
  if (session.terminalId) return null;
  // Sub-agents ask in the terminal of their parent.
  if (parent?.terminalId) return `Answer in the Control tab of ${parent.displayName}`;
  return `Answer in the terminal on ${session.hostId}`;
}

function describeApproval(
  session: AgentSession,
  parent: AgentSession | null
): ApprovalBannerModel {
  return {
    description: session.approval?.description ?? null,
    command: session.approval?.detail ?? null,
    since: urgentSince(session),
    answerIn: whereToAnswer(session, parent),
    doubt: isUnconfirmed(session) ? UNCONFIRMED_APPROVAL : null,
  };
}

export const NO_ERROR_DETAILS = "No details reported by the agent";

function latestErrorReason(session: AgentSession): string | null {
  const errors = session.recentActivity.filter((item) => item.state === "error");
  return errors[errors.length - 1]?.errorMessage ?? null;
}

export function defaultInspectorWidth(viewportWidth: number): number {
  const responsiveCap = Math.max(320, Math.floor(viewportWidth * 0.46));
  return Math.min(INSPECTOR_DEFAULT_WIDTH, responsiveCap);
}

export function clampInspectorWidth(width: number, viewportWidth: number): number {
  const maxAllowed = Math.min(
    INSPECTOR_MAX_WIDTH,
    Math.max(320, Math.floor(viewportWidth - 32))
  );
  const minAllowed = Math.min(INSPECTOR_MIN_WIDTH, maxAllowed);
  return Math.max(minAllowed, Math.min(maxAllowed, Math.round(width)));
}

export function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  if (totalSec < 60) return `${totalSec}s`;

  const totalMin = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  if (totalMin < 60) {
    return `${totalMin}m ${String(sec).padStart(2, "0")}s`;
  }

  const totalHours = Math.floor(totalMin / 60);
  const min = totalMin % 60;
  if (totalHours < 24) {
    return `${totalHours}h ${String(min).padStart(2, "0")}m`;
  }

  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  return `${days}d ${String(hours).padStart(2, "0")}h`;
}

export function formatRelativeTime(isoTimestamp: string, nowMs: number): string {
  const ts = Date.parse(isoTimestamp);
  if (Number.isNaN(ts)) return "—";

  const elapsedSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (elapsedSec < 2) return "just now";
  if (elapsedSec < 60) return `${elapsedSec}s ago`;

  const elapsedMin = Math.floor(elapsedSec / 60);
  if (elapsedMin < 60) return `${elapsedMin}m ago`;

  const elapsedHours = Math.floor(elapsedMin / 60);
  if (elapsedHours < 24) return `${elapsedHours}h ago`;

  const elapsedDays = Math.floor(elapsedHours / 24);
  return `${elapsedDays}d ago`;
}

export function formatErrorRate(toolCalls: number, errors: number): string {
  if (errors <= 0 || toolCalls <= 0) return "0%";
  const pct = (errors / toolCalls) * 100;
  return Number.isInteger(pct) ? `${pct}%` : `${pct.toFixed(1)}%`;
}

export function shortenSessionId(sessionId: string): string {
  if (sessionId.length <= 16) return sessionId;
  return `${sessionId.slice(0, 8)}…${sessionId.slice(-6)}`;
}

export function formatPid(pid: number | null | undefined): string {
  return pid != null ? String(pid) : "—";
}

export function computeStateBreakdown(
  activity: ActivityLogItem[]
): StateBreakdownSegment[] {
  const counts = new Map<ActivityState, number>();
  let total = 0;

  for (const item of activity) {
    if (item.state === "idle" || item.state === "offline") continue;
    counts.set(item.state, (counts.get(item.state) ?? 0) + 1);
    total += 1;
  }

  if (total === 0) return [];

  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([state, count]) => ({
      state,
      count,
      pct: Math.round((count / total) * 100),
    }));
}

export function extractRecentTargets(
  activity: ActivityLogItem[],
  limit = 8
): RecentTargetItem[] {
  const byTarget = new Map<string, RecentTargetItem>();
  const ordered: RecentTargetItem[] = [];

  for (let i = activity.length - 1; i >= 0; i -= 1) {
    const item = activity[i];
    const target = item.target?.trim();
    if (!target) continue;

    const existing = byTarget.get(target);
    if (existing) {
      existing.count += 1;
      continue;
    }

    const entry: RecentTargetItem = {
      target,
      toolName: item.toolName,
      state: item.state,
      timestamp: item.timestamp,
      count: 1,
    };
    byTarget.set(target, entry);
    ordered.push(entry);
  }

  return ordered.slice(0, limit);
}

export function describeFocusBanner(
  session: AgentSession,
  parent: AgentSession | null = null
): FocusBannerModel {
  const toolLabel = session.activeTool?.trim() || null;
  const detail = session.activeTarget?.trim() || null;

  if (session.state === "waiting_approval") {
    return {
      tone: "approval",
      headline: isUnconfirmed(session) ? "May need your approval" : "Needs your approval",
      toolLabel,
      detail: detail ?? "Waiting for user confirmation in the agent session",
      errorReason: null,
      approval: describeApproval(session, parent),
    };
  }
  if (session.state === "error") {
    return {
      tone: "error",
      headline: "Recent tool or turn error",
      toolLabel,
      detail,
      errorReason: latestErrorReason(session),
      approval: null,
    };
  }
  if (session.state === "idle") {
    return {
      tone: "idle",
      headline: "Idle in lounge",
      toolLabel: null,
      detail: "Standing by for the next prompt or sub-agent task",
      errorReason: null,
      approval: null,
    };
  }
  if (session.state === "offline") {
    return {
      tone: "offline",
      headline: "Session offline",
      toolLabel: null,
      detail: "Process ended or timed out",
      errorReason: null,
      approval: null,
    };
  }
  return {
    tone: "active",
    headline: STATE_LABEL[session.state],
    toolLabel,
    detail: detail ?? (toolLabel ? `Running ${toolLabel}` : "Processing current step"),
    errorReason: null,
    approval: null,
  };
}

export function stepSessionId(
  orderedIds: string[],
  currentId: string | null,
  delta: -1 | 1
): string | null {
  if (orderedIds.length === 0) return null;
  if (!currentId) return orderedIds[0];

  const idx = orderedIds.indexOf(currentId);
  if (idx === -1) return orderedIds[0];

  const nextIdx = (idx + delta + orderedIds.length) % orderedIds.length;
  return orderedIds[nextIdx];
}
