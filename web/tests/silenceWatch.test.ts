import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import {
  HEARTBEAT_INTERVAL_MS,
  LONGEST_TIMER_DELAY_MS,
  SILENCE_LIMIT_MS,
  watchSilence,
} from "../src/silenceWatch.ts";

let now = 0;
let pending: { run: () => void; ms: number } | null = null;
const globals = globalThis as unknown as Record<string, unknown>;
const originalWindow = globals.window;

/** Runs the timer `lateMs` after it was due, like a throttled tab or a sleeping laptop. */
function fire(lateMs: number) {
  assert.ok(pending, "no timer");
  const { run, ms } = pending;
  pending = null;
  now += ms + lateMs;
  run();
}

beforeEach(() => {
  now = 1_000_000;
  pending = null;
  mock.method(Date, "now", () => now);
  globals.window = {
    setTimeout: (run: () => void, ms: number) => {
      pending = { run, ms };
      return 1;
    },
    clearTimeout: () => {
      pending = null;
    },
  };
});

afterEach(() => {
  mock.restoreAll();
  globals.window = originalWindow;
});

test("a throttled background tab still reports silence at its first late timer", () => {
  const onSilent = mock.fn();
  watchSilence(onSilent).restart();
  assert.equal(pending?.ms, SILENCE_LIMIT_MS);
  fire(LONGEST_TIMER_DELAY_MS);
  assert.equal(onSilent.mock.callCount(), 1);
});

test("after sleep the hub gets one interval to show that it is there", () => {
  const onSilent = mock.fn();
  const watch = watchSilence(onSilent);
  watch.restart();
  fire(LONGEST_TIMER_DELAY_MS + 1);
  assert.equal(onSilent.mock.callCount(), 0);
  assert.equal(pending?.ms, HEARTBEAT_INTERVAL_MS);

  watch.restart();
  assert.equal(pending?.ms, SILENCE_LIMIT_MS);
  fire(LONGEST_TIMER_DELAY_MS + 1);
  fire(LONGEST_TIMER_DELAY_MS + 1);
  assert.equal(onSilent.mock.callCount(), 1, "the extra time is given only once");
  assert.equal(pending, null);
});

test("stop cancels the timer", () => {
  const watch = watchSilence(() => assert.fail("stopped"));
  watch.restart();
  watch.stop();
  assert.equal(pending, null);
});
