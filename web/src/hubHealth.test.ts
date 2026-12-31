import assert from "node:assert/strict";
import { test } from "node:test";
import { failedSources, fetchHubHealth, workingSources } from "./hubHealth.ts";

const answer = (body: unknown, ok = true) => async () => ({ ok, json: async () => body });

test("reads the sources and the last hook, and sends the token", async () => {
  let sent: RequestInit | undefined;
  const health = await fetchHubHealth({
    token: "t0k",
    fetchImpl: async (_, init) => {
      sent = init;
      return {
        ok: true,
        json: async () => ({
          status: "degraded",
          sources: [
            { name: "Codex", ok: false, last_poll_at: null },
            { name: "Pi", ok: true, last_poll_at: "2026-12-31T00:00:00Z" },
          ],
          last_hook_at: "2026-12-31T00:00:01Z",
        }),
      };
    },
  });
  assert.deepEqual(sent?.headers, { Authorization: "Bearer t0k" });
  assert.deepEqual(failedSources(health), ["Codex"]);
  assert.deepEqual(workingSources(health), ["Pi"]);
  assert.equal(health?.lastHookAt, "2026-12-31T00:00:01Z");
});

test("knows nothing when the hub is older, refuses or does not answer", async () => {
  const unreachable = async () => {
    throw new Error("offline");
  };
  for (const fetchImpl of [answer({ status: "ok" }), answer({}, false), unreachable]) {
    const health = await fetchHubHealth({ token: null, fetchImpl });
    assert.equal(health, null);
    assert.deepEqual(failedSources(health), []);
  }
});
