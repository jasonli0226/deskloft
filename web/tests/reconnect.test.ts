import assert from "node:assert/strict";
import { test } from "node:test";
import { reconnectDelayMs } from "../src/reconnect.ts";

const LONGEST = () => 1;
const SHORTEST = () => 0;

test("delay doubles with each failed attempt up to a cap", () => {
  const delays = [0, 1, 2, 3, 4, 5, 50].map((n) => reconnectDelayMs(n, LONGEST));
  assert.deepEqual(delays, [1500, 3000, 6000, 12000, 24000, 30000, 30000]);
});

test("jitter shortens the delay by at most half", () => {
  assert.equal(reconnectDelayMs(0, SHORTEST), 750);
  assert.equal(reconnectDelayMs(50, SHORTEST), 15000);
});
