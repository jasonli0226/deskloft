import assert from "node:assert/strict";
import { test } from "node:test";
import { allAgentRows, waitingAgentRows } from "./agentRows.ts";
import { computeLoftLayout } from "./scene/layout.ts";
import { MAX_DESKS } from "./scene/room.ts";
import type { AgentSession } from "./types.ts";

function session(sessionId: string, overrides: Partial<AgentSession> = {}): AgentSession {
  return {
    sessionId,
    hostId: "host",
    agentKind: "claude-code",
    displayName: "Claude Code",
    controlMode: "readonly",
    workspacePath: `~/projects/${sessionId}`,
    state: "coding",
    startedAt: "2026-12-30T00:00:00Z",
    lastEventAt: "2026-12-30T00:00:00Z",
    metrics: { toolCalls: 0, errors: 0, activeSubagents: 0 },
    recentActivity: [],
    ...overrides,
  };
}

test("lists every agent once, with its sub-agents below it, also without pod or desk", () => {
  const mains = Array.from({ length: MAX_DESKS + 1 }, (_, i) => session(`m${i + 10}`));
  const subagents = Array.from({ length: 8 }, (_, i) =>
    session(`s${i}`, { parentSessionId: "m10", displayName: `helper ${i}` })
  );
  const layout = computeLoftLayout([...mains, ...subagents], false);
  const rows = allAgentRows(layout);

  assert.equal(new Set(rows.map((row) => row.sessionId)).size, mains.length + subagents.length);
  assert.equal(rows.length, mains.length + subagents.length);
  const first = rows.findIndex((row) => row.sessionId === "m10");
  assert.deepEqual(
    rows.slice(first, first + 9).map((row) => row.isSubagent),
    [false, ...Array(8).fill(true)]
  );
  assert.equal(rows[first].name, "Claude Code · m10");
  assert.equal(rows[first].detail, "~/projects/m10");
  assert.match(rows[first + 1].detail, /^helper/);
});

test("a row names the task", () => {
  const main = session("m", { taskName: "Fix login" });
  const helper = session("s", { parentSessionId: "m", taskName: "Find the bug" });
  const rows = allAgentRows(computeLoftLayout([main, helper], false));
  assert.deepEqual(
    rows.map((row) => [row.name, row.detail]),
    [
      ["Claude Code · m", "Fix login · ~/projects/m"],
      ["Claude Code · s", "Find the bug"],
    ]
  );
});

test("an agent without a desk shows the state of the sub-agent that needs the user", () => {
  const main = session("m");
  const asks = session("s", { parentSessionId: "m", state: "waiting_approval" });
  const [row] = waitingAgentRows([{ session: main, shown: asks, subagents: [asks] }]);
  assert.deepEqual([row.sessionId, row.state], ["m", "waiting_approval"]);
});
