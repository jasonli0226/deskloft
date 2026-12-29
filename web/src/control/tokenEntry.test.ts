import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { isPossibleToken, QUIET_MS, waitForQuiet } from "./tokenEntry.ts";

beforeEach(() => mock.timers.enable({ apis: ["setTimeout"] }));
afterEach(() => mock.timers.reset());

test("typing that began in the terminal holds the token field back", () => {
  let quiet = 0;
  const typing = waitForQuiet(() => (quiet += 1));
  for (let i = 0; i < 5; i += 1) {
    mock.timers.tick(QUIET_MS - 1);
    typing.keyPressed();
  }
  assert.equal(quiet, 0);
  mock.timers.tick(QUIET_MS);
  assert.equal(quiet, 1);
});

test("stops waiting when the field goes away", () => {
  let quiet = 0;
  const typing = waitForQuiet(() => (quiet += 1));
  typing.stop();
  mock.timers.tick(QUIET_MS * 2);
  assert.equal(quiet, 0);
});

test("text for an agent is not taken for a token", () => {
  for (const text of ["", "y", "1", "yes please", "fix the failing test now", "naïve-token-0123456789"]) {
    assert.equal(isPossibleToken(text), false, text);
  }
  assert.equal(isPossibleToken("0123456789abcdef"), true);
  assert.equal(isPossibleToken(" 0123456789abcdef\n"), true);
});
