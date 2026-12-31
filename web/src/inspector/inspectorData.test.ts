import assert from "node:assert/strict";
import test from "node:test";
import type { ActivityLogItem, AgentSession } from "../types.ts";
import {
  INSPECTOR_DEFAULT_WIDTH,
  INSPECTOR_MAX_WIDTH,
  INSPECTOR_MIN_WIDTH,
  clampInspectorWidth,
  computeStateBreakdown,
  defaultInspectorWidth,
  UNCONFIRMED_APPROVAL,
  describeFocusBanner,
  extractRecentTargets,
  formatDuration,
  formatErrorRate,
  formatPid,
  formatRelativeTime,
  shortenSessionId,
  stepSessionId,
} from "./inspectorData.ts";

function makeSession(overrides: Partial<AgentSession>): AgentSession {
  return {
    sessionId: "sess-1234567890abcdef",
    hostId: "ubuntu-dev",
    agentKind: "claude-code",
    displayName: "Claude Code",
    controlMode: "readonly",
    workspacePath: "~/projects/deskloft",
    state: "coding",
    startedAt: "2026-12-29T10:00:00Z",
    lastEventAt: "2026-12-29T10:05:00Z",
    metrics: { toolCalls: 10, errors: 1, activeSubagents: 0 },
    recentActivity: [],
    ...overrides,
  };
}

test("formatDuration renders seconds, minutes, hours, and clamps negative values", () => {
  assert.equal(formatDuration(-5000), "0s");
  assert.equal(formatDuration(900), "0s");
  assert.equal(formatDuration(42_000), "42s");
  assert.equal(formatDuration(248_000), "4m 08s");
  assert.equal(formatDuration(4_320_000), "1h 12m");
  assert.equal(formatDuration(90_000_000), "1d 01h");
});

test("formatRelativeTime formats elapsed time cleanly", () => {
  const now = Date.parse("2026-12-29T10:05:00Z");
  assert.equal(formatRelativeTime("2026-12-29T10:05:01Z", now), "just now");
  assert.equal(formatRelativeTime("2026-12-29T10:04:59Z", now), "just now");
  assert.equal(formatRelativeTime("2026-12-29T10:04:46Z", now), "14s ago");
  assert.equal(formatRelativeTime("2026-12-29T10:02:00Z", now), "3m ago");
  assert.equal(formatRelativeTime("2026-12-29T08:05:00Z", now), "2h ago");
  assert.equal(formatRelativeTime("2026-12-28T10:05:00Z", now), "1d ago");
});

test("computeStateBreakdown aggregates active states sorted by frequency", () => {
  const activity: ActivityLogItem[] = [
    { timestamp: "2026-12-29T10:00:01Z", state: "reading", toolName: "Read", target: "a.ts" },
    { timestamp: "2026-12-29T10:00:02Z", state: "coding", toolName: "Edit", target: "a.ts" },
    { timestamp: "2026-12-29T10:00:03Z", state: "coding", toolName: "Edit", target: "b.ts" },
    { timestamp: "2026-12-29T10:00:04Z", state: "terminal", toolName: "Bash", target: "pnpm test" },
    { timestamp: "2026-12-29T10:00:05Z", state: "idle" },
    { timestamp: "2026-12-29T10:00:06Z", state: "offline" },
  ];

  const segments = computeStateBreakdown(activity);
  assert.deepEqual(
    segments.map((s) => ({ state: s.state, count: s.count, pct: s.pct })),
    [
      { state: "coding", count: 2, pct: 50 },
      { state: "reading", count: 1, pct: 25 },
      { state: "terminal", count: 1, pct: 25 },
    ]
  );
  assert.deepEqual(
    computeStateBreakdown([{ timestamp: "2026-12-29T10:00:05Z", state: "idle" }]),
    []
  );
});

test("extractRecentTargets deduplicates newest-first with appearance counts and limit", () => {
  const activity: ActivityLogItem[] = [
    { timestamp: "2026-12-29T10:00:01Z", state: "reading", toolName: "Read", target: "src/a.ts" },
    { timestamp: "2026-12-29T10:00:02Z", state: "thinking" },
    { timestamp: "2026-12-29T10:00:03Z", state: "terminal", toolName: "Bash", target: "cargo test" },
    { timestamp: "2026-12-29T10:00:04Z", state: "coding", toolName: "Edit", target: "src/a.ts" },
    { timestamp: "2026-12-29T10:00:05Z", state: "reading", toolName: "Read", target: "   " },
    { timestamp: "2026-12-29T10:00:06Z", state: "browsing", toolName: "WebFetch", target: "docs.rs" },
  ];

  const items = extractRecentTargets(activity, 2);
  assert.equal(items.length, 2);
  assert.equal(items[0].target, "docs.rs");
  assert.equal(items[0].count, 1);
  assert.equal(items[1].target, "src/a.ts");
  assert.equal(items[1].toolName, "Edit");
  assert.equal(items[1].state, "coding");
  assert.equal(items[1].count, 2);
});

test("describeFocusBanner emphasizes waiting_approval and error states", () => {
  const approval = describeFocusBanner(
    makeSession({
      state: "waiting_approval",
      activeTool: "Bash",
      activeTarget: "git push origin feat/inspector-v1",
    })
  );
  assert.equal(approval.tone, "approval");
  assert.equal(approval.toolLabel, "Bash");
  assert.equal(approval.detail, "git push origin feat/inspector-v1");

  const err = describeFocusBanner(
    makeSession({
      state: "error",
      activeTool: "Bash",
      activeTarget: "pnpm test",
    })
  );
  assert.equal(err.tone, "error");
  assert.equal(err.detail, "pnpm test");

  const idle = describeFocusBanner(
    makeSession({ state: "idle", activeTool: undefined, activeTarget: undefined })
  );
  assert.equal(idle.tone, "idle");
  assert.equal(idle.toolLabel, null);
});

test("describeFocusBanner shows the whole command that waits, and where to answer", () => {
  const since = "2026-12-29T10:01:00Z";
  const waiting = makeSession({
    state: "waiting_approval",
    activeTool: "Bash",
    activeTarget: "git push",
    approval: { since, description: "Push the branch", detail: "git push --force origin main" },
  });
  assert.deepEqual(describeFocusBanner(waiting).approval, {
    description: "Push the branch",
    command: "git push --force origin main",
    since,
    answerIn: "Answer in the terminal on ubuntu-dev",
    doubt: null,
  });

  const launched = { ...waiting, terminalId: "t1", terminalStatus: "running" as const };
  assert.equal(describeFocusBanner(launched).approval?.answerIn, null);
  assert.equal(
    describeFocusBanner(waiting, launched).approval?.answerIn,
    "Answer in the Control tab of Claude Code"
  );
  assert.equal(describeFocusBanner({ ...waiting, state: "terminal" }).approval, null);

  const unknown = describeFocusBanner({ ...waiting, approval: undefined }).approval;
  assert.equal(unknown?.command, null);
  assert.equal(unknown?.since, waiting.lastEventAt);
});

test("describeFocusBanner says when the agent behind an approval may be gone", () => {
  const approval = { since: "2026-12-29T10:01:00Z", unconfirmed: true };
  const banner = describeFocusBanner(makeSession({ state: "waiting_approval", approval }));
  assert.equal(banner.headline, "May need your approval");
  assert.equal(banner.approval?.doubt, UNCONFIRMED_APPROVAL);
});

test("describeFocusBanner explains the latest error only while in error", () => {
  const recentActivity: ActivityLogItem[] = [
    { timestamp: "2026-12-29T10:00:00Z", state: "error", errorMessage: "old" },
    { timestamp: "2026-12-29T10:00:01Z", state: "error", errorMessage: "no such file" },
    { timestamp: "2026-12-29T10:00:02Z", state: "thinking" },
  ];
  const reasonIn = (overrides: Partial<AgentSession>) =>
    describeFocusBanner(makeSession({ recentActivity, ...overrides })).errorReason;

  assert.equal(reasonIn({ state: "error" }), "no such file");
  assert.equal(reasonIn({ state: "thinking" }), null);
});

test("describeFocusBanner never shows the reason of an older error", () => {
  const recentActivity: ActivityLogItem[] = [
    { timestamp: "2026-12-29T10:00:00Z", state: "error", errorMessage: "old" },
    { timestamp: "2026-12-29T10:00:01Z", state: "error" },
  ];
  const banner = describeFocusBanner(makeSession({ state: "error", recentActivity }));
  assert.equal(banner.errorReason, null);
});

test("stepSessionId wraps around prev and next across visible sessions", () => {
  const ids = ["a", "b", "c"];
  assert.equal(stepSessionId(ids, "a", 1), "b");
  assert.equal(stepSessionId(ids, "c", 1), "a");
  assert.equal(stepSessionId(ids, "a", -1), "c");
  assert.equal(stepSessionId(ids, "missing", 1), "a");
  assert.equal(stepSessionId([], "a", 1), null);
});

test("inspector width clamping respects min, max, and viewport bounds", () => {
  assert.equal(defaultInspectorWidth(1440), INSPECTOR_DEFAULT_WIDTH);
  assert.equal(defaultInspectorWidth(900), Math.floor(900 * 0.46));
  assert.equal(clampInspectorWidth(200, 1440), INSPECTOR_MIN_WIDTH);
  assert.equal(clampInspectorWidth(1200, 1440), INSPECTOR_MAX_WIDTH);
  assert.equal(clampInspectorWidth(600, 500), 468);
});

test("formatErrorRate and shortenSessionId format cleanly", () => {
  assert.equal(formatErrorRate(0, 0), "0%");
  assert.equal(formatErrorRate(8, 1), "12.5%");
  assert.equal(formatErrorRate(4, 0), "0%");
  assert.equal(shortenSessionId("short-id"), "short-id");
  assert.equal(shortenSessionId("1234567890abcdef123456"), "12345678…123456");
  assert.equal(formatPid(4210), "4210");
  assert.equal(formatPid(undefined), "—");
  assert.equal(formatPid(null), "—");
});
