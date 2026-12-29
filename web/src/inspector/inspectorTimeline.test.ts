import assert from "node:assert/strict";
import test from "node:test";
import type { ActivityLogItem } from "../types.ts";
import {
  buildTimelineGroups,
  countTimelineFilters,
  extractTargetCalls,
  formatStepDuration,
  matchesTimelineFilter,
} from "./inspectorTimeline.ts";

const SAMPLE_ACTIVITY: ActivityLogItem[] = [
  {
    timestamp: "2026-12-29T10:00:00Z",
    state: "reading",
    toolName: "Read",
    target: "src/server.rs",
    description: "Inspect server routes (lines 1-80)",
  },
  {
    timestamp: "2026-12-29T10:00:04Z",
    state: "thinking",
  },
  {
    timestamp: "2026-12-29T10:00:07Z",
    state: "thinking",
  },
  {
    timestamp: "2026-12-29T10:00:12Z",
    state: "coding",
    toolName: "Edit",
    target: "src/server.rs",
    durationMs: 650,
  },
  {
    timestamp: "2026-12-29T10:00:15Z",
    state: "waiting_approval",
    toolName: "Bash",
    target: "git push",
    description: "Push feature branch",
  },
  {
    timestamp: "2026-12-29T10:00:25Z",
    state: "terminal",
    toolName: "Bash",
    target: "cargo test",
    detail: "cargo test --offline",
    exitCode: 0,
    durationMs: 3420,
  },
  {
    timestamp: "2026-12-29T10:00:30Z",
    state: "error",
    toolName: "Bash",
    target: "pnpm build",
    exitCode: 1,
  },
];

test("matchesTimelineFilter and countTimelineFilters classify all 6 filters", () => {
  const counts = countTimelineFilters(SAMPLE_ACTIVITY);
  assert.deepEqual(counts, {
    all: 7,
    coding: 1,
    terminal: 1,
    reading: 1,
    errors: 1,
    approvals: 1,
  });

  assert.equal(matchesTimelineFilter(SAMPLE_ACTIVITY[0], "reading"), true);
  assert.equal(matchesTimelineFilter(SAMPLE_ACTIVITY[0], "coding"), false);
  assert.equal(matchesTimelineFilter(SAMPLE_ACTIVITY[3], "coding"), true);
  assert.equal(matchesTimelineFilter(SAMPLE_ACTIVITY[4], "approvals"), true);
  assert.equal(matchesTimelineFilter(SAMPLE_ACTIVITY[5], "terminal"), true);
  assert.equal(matchesTimelineFilter(SAMPLE_ACTIVITY[6], "errors"), true);
  assert.equal(matchesTimelineFilter(SAMPLE_ACTIVITY[1], "all"), true);
});

test("buildTimelineGroups computes step deltas before filtering and collapses consecutive identical states", () => {
  const allGroups = buildTimelineGroups(SAMPLE_ACTIVITY, "all");
  // Two consecutive `thinking` items collapse into 1 group, so 7 items -> 6 groups.
  assert.equal(allGroups.length, 6);

  // Newest first: error -> terminal -> waiting_approval -> coding -> thinking (x2) -> reading.
  assert.equal(allGroups[0].state, "error");
  assert.equal(allGroups[0].stepDeltaMs, null);

  assert.equal(allGroups[1].state, "terminal");
  assert.equal(allGroups[1].durationMs, 3420);
  assert.equal(allGroups[1].stepDeltaMs, 5000);

  assert.equal(allGroups[4].state, "thinking");
  assert.equal(allGroups[4].count, 2);
  assert.equal(allGroups[4].entries.length, 2);
  // 10:00:04 -> 10:00:07 (3s) and 10:00:07 -> 10:00:12 (5s), total 8s.
  assert.equal(allGroups[4].entries[0].timestamp, "2026-12-29T10:00:07Z");
  assert.equal(allGroups[4].entries[0].stepDeltaMs, 5000);
  assert.equal(allGroups[4].entries[1].timestamp, "2026-12-29T10:00:04Z");
  assert.equal(allGroups[4].entries[1].stepDeltaMs, 3000);
  assert.equal(allGroups[4].stepDeltaMs, 8000);

  // Filtering preserves the original step delta (reading 10:00:00 -> thinking 10:00:04 = 4000ms).
  const readingOnly = buildTimelineGroups(SAMPLE_ACTIVITY, "reading");
  assert.equal(readingOnly.length, 1);
  assert.equal(readingOnly[0].stepDeltaMs, 4000);
});

test("buildTimelineGroups does not collapse consecutive calls with distinct targets", () => {
  const activity: ActivityLogItem[] = [
    { timestamp: "2026-12-29T10:00:00Z", state: "reading", toolName: "Read", target: "a.ts" },
    { timestamp: "2026-12-29T10:00:02Z", state: "reading", toolName: "Read", target: "b.ts" },
    { timestamp: "2026-12-29T10:00:05Z", state: "reading", toolName: "Read", target: "b.ts" },
  ];

  const groups = buildTimelineGroups(activity, "all");
  assert.equal(groups.length, 2);
  assert.equal(groups[0].target, "b.ts");
  assert.equal(groups[0].count, 2);
  assert.equal(groups[1].target, "a.ts");
  assert.equal(groups[1].count, 1);
});

test("extractTargetCalls returns every matching call newest-first with step deltas", () => {
  const calls = extractTargetCalls(SAMPLE_ACTIVITY, "src/server.rs");
  assert.equal(calls.length, 2);
  assert.equal(calls[0].toolName, "Edit");
  assert.equal(calls[0].durationMs, 650);
  assert.equal(calls[0].stepDeltaMs, 3000);
  assert.equal(calls[1].toolName, "Read");
  assert.equal(calls[1].description, "Inspect server routes (lines 1-80)");
  assert.equal(calls[1].stepDeltaMs, 4000);
});

test("formatStepDuration formats milliseconds, seconds, and minutes cleanly", () => {
  assert.equal(formatStepDuration(0), "0ms");
  assert.equal(formatStepDuration(420), "420ms");
  assert.equal(formatStepDuration(1500), "1.5s");
  assert.equal(formatStepDuration(12_000), "12s");
  assert.equal(formatStepDuration(125_000), "2m 05s");
});

test("timeline groups keep the error message of each occurrence", () => {
  const failed = (timestamp: string, errorMessage: string): ActivityLogItem => ({
    timestamp,
    state: "error",
    toolName: "Bash",
    target: "cargo test",
    errorMessage,
  });
  const [group] = buildTimelineGroups(
    [failed("2026-12-29T10:00:00Z", "first"), failed("2026-12-29T10:00:01Z", "second")],
    "errors"
  );
  assert.equal(group.errorMessage, "second");
  assert.deepEqual(group.entries.map((entry) => entry.errorMessage), ["second", "first"]);
});
