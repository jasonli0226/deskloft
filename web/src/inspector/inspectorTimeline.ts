import type { ActivityLogItem, ActivityState } from "../types.ts";
import { formatDuration } from "./inspectorData.ts";

export type TimelineFilter =
  | "all"
  | "coding"
  | "terminal"
  | "reading"
  | "errors"
  | "approvals";

export const TIMELINE_FILTERS: { id: TimelineFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "coding", label: "Coding" },
  { id: "terminal", label: "Terminal" },
  { id: "reading", label: "Reading" },
  { id: "errors", label: "Errors" },
  { id: "approvals", label: "Approvals" },
];

export interface AnnotatedActivityItem extends ActivityLogItem {
  /** Chronological index in session.recentActivity (0 = oldest). */
  index: number;
  /** Elapsed milliseconds until the next recorded event, or null if latest/unparseable. */
  stepDeltaMs: number | null;
}

export interface TimelineGroup {
  key: string;
  state: ActivityState;
  toolName?: string;
  target?: string;
  description?: string;
  detail?: string;
  durationMs?: number;
  exitCode?: number;
  errorMessage?: string;
  /** Latest timestamp in this collapsed group. */
  timestamp: string;
  /** Earliest timestamp in this collapsed group. */
  firstTimestamp: string;
  /** Sum of step deltas across entries in the group (null if none available). */
  stepDeltaMs: number | null;
  count: number;
  /** Individual occurrences ordered newest-first. */
  entries: AnnotatedActivityItem[];
}

export function matchesTimelineFilter(
  item: ActivityLogItem,
  filter: TimelineFilter
): boolean {
  switch (filter) {
    case "all":
      return true;
    case "coding":
      return item.state === "coding";
    case "terminal":
      return item.state === "terminal";
    case "reading":
      return item.state === "reading";
    case "errors":
      return item.state === "error";
    case "approvals":
      return item.state === "waiting_approval";
  }
}

export function countTimelineFilters(
  activity: ActivityLogItem[]
): Record<TimelineFilter, number> {
  const counts: Record<TimelineFilter, number> = {
    all: activity.length,
    coding: 0,
    terminal: 0,
    reading: 0,
    errors: 0,
    approvals: 0,
  };

  for (const item of activity) {
    if (item.state === "coding") counts.coding += 1;
    else if (item.state === "terminal") counts.terminal += 1;
    else if (item.state === "reading") counts.reading += 1;
    else if (item.state === "error") counts.errors += 1;
    else if (item.state === "waiting_approval") counts.approvals += 1;
  }

  return counts;
}

/**
 * Annotates chronological activity with step duration deltas before any
 * filtering or reversing so filtered views keep accurate per-step timings.
 */
export function annotateStepDeltas(
  activity: ActivityLogItem[]
): AnnotatedActivityItem[] {
  return activity.map((item, idx) => {
    let stepDeltaMs: number | null = null;
    if (idx + 1 < activity.length) {
      const start = Date.parse(item.timestamp);
      const end = Date.parse(activity[idx + 1].timestamp);
      if (!Number.isNaN(start) && !Number.isNaN(end) && end >= start) {
        stepDeltaMs = end - start;
      }
    }
    return { ...item, index: idx, stepDeltaMs };
  });
}

function collapseSignature(item: ActivityLogItem): string {
  return `${item.state}\u0000${item.toolName ?? ""}\u0000${item.target?.trim() ?? ""}`;
}

export function buildTimelineGroups(
  activity: ActivityLogItem[],
  filter: TimelineFilter
): TimelineGroup[] {
  const annotated = annotateStepDeltas(activity);
  const filtered = annotated.filter((item) => matchesTimelineFilter(item, filter));

  const groups: TimelineGroup[] = [];
  for (let i = filtered.length - 1; i >= 0; i -= 1) {
    const entry = filtered[i];
    const sig = collapseSignature(entry);
    const prev = groups[groups.length - 1];

    if (prev && collapseSignature(prev) === sig) {
      prev.count += 1;
      prev.firstTimestamp = entry.timestamp;
      prev.entries.push(entry);
      if (entry.stepDeltaMs !== null) {
        prev.stepDeltaMs = (prev.stepDeltaMs ?? 0) + entry.stepDeltaMs;
      }
      continue;
    }

    groups.push({
      key: `${entry.index}-${entry.timestamp}`,
      state: entry.state,
      toolName: entry.toolName,
      target: entry.target,
      description: entry.description,
      detail: entry.detail,
      durationMs: entry.durationMs,
      exitCode: entry.exitCode,
      errorMessage: entry.errorMessage,
      timestamp: entry.timestamp,
      firstTimestamp: entry.timestamp,
      stepDeltaMs: entry.stepDeltaMs,
      count: 1,
      entries: [entry],
    });
  }

  return groups;
}

export function extractTargetCalls(
  activity: ActivityLogItem[],
  target: string
): AnnotatedActivityItem[] {
  const normalized = target.trim();
  if (!normalized) return [];

  const annotated = annotateStepDeltas(activity);
  const matches: AnnotatedActivityItem[] = [];
  for (let i = annotated.length - 1; i >= 0; i -= 1) {
    if (annotated[i].target?.trim() === normalized) {
      matches.push(annotated[i]);
    }
  }
  return matches;
}

export function formatStepDuration(ms: number): string {
  const clamped = Math.max(0, Math.round(ms));
  if (clamped < 1000) return `${clamped}ms`;
  if (clamped < 10_000) {
    const sec = clamped / 1000;
    return Number.isInteger(sec) ? `${sec}s` : `${sec.toFixed(1)}s`;
  }
  return formatDuration(clamped);
}
