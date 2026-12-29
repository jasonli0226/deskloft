import assert from "node:assert/strict";
import test from "node:test";
import { dismissSession } from "./sessionsApi.ts";

test("dismissSession encodes session IDs and sends bearer token when present", async () => {
  const calls: { url: string; init?: RequestInit }[] = [];
  const res = await dismissSession("s1:agent/2", {
    token: "secret-tok",
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return { ok: true, status: 204 };
    },
  });

  assert.equal(res.ok, true);
  assert.equal(res.status, 204);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/v1/sessions/s1%3Aagent%2F2");
  assert.equal(calls[0].init?.method, "DELETE");
  assert.deepEqual(calls[0].init?.headers, {
    Authorization: "Bearer secret-tok",
  });
});

test("dismissSession omits Authorization without token and treats 404 as already dismissed", async () => {
  const calls: { url: string; init?: RequestInit }[] = [];
  const res = await dismissSession("gone-session", {
    token: null,
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return { ok: false, status: 404 };
    },
  });

  assert.equal(res.ok, true);
  assert.equal(res.status, 404);
  assert.deepEqual(calls[0].init?.headers, {});
});

test("dismissSession reports auth and network errors cleanly", async () => {
  const unauth = await dismissSession("s1", {
    token: null,
    fetchImpl: async () => ({ ok: false, status: 401 }),
  });
  assert.equal(unauth.ok, false);
  assert.equal(unauth.status, 401);
  assert.match(unauth.error ?? "", /token/i);

  const offline = await dismissSession("s1", {
    token: null,
    fetchImpl: async () => {
      throw new Error("network down");
    },
  });
  assert.equal(offline.ok, false);
  assert.equal(offline.status, 0);
  assert.match(offline.error ?? "", /reach/i);
});
