import assert from "node:assert/strict";
import { test } from "node:test";
import { afterPhase, describeConnection, FIRST_CONNECTION } from "./connectionStatus.ts";
import type { TerminalPhase } from "./terminalSocket.ts";

/** The status after each phase. A screen reader announces each change of it. */
function texts(steps: [TerminalPhase, number?][]): string[] {
  let connection = FIRST_CONNECTION;
  return steps.map(([phase, closeCode]) => {
    connection = afterPhase(connection, phase, closeCode);
    return describeConnection(connection);
  });
}

test("a lasting outage is one message", () => {
  const outage: [TerminalPhase, number?][] = [["connecting"], ["open"], ["reconnecting", 1006]];
  for (let i = 0; i < 3; i += 1) outage.push(["connecting"], ["reconnecting", 1006]);
  const seen = texts([...outage, ["connecting"], ["open"]]);
  const changes = seen.filter((text, i) => text !== seen[i - 1]);
  assert.deepEqual(changes, ["Connecting…", "Connected", "Reconnecting…", "Connected"]);
});

test("the reason of a failure stays during the next attempt", () => {
  const full = "8 viewers already. Retrying…";
  assert.deepEqual(texts([["reconnecting", 4009], ["connecting"], ["reconnecting", 4009]]), [
    full,
    full,
    full,
  ]);
});

test("the user can connect now after a failure, but not during an attempt", () => {
  const failed = afterPhase(FIRST_CONNECTION, "reconnecting", 1006);
  assert.deepEqual([failed.hasFailed, failed.canRetry], [true, true]);
  const trying = afterPhase(failed, "connecting");
  assert.deepEqual([trying.hasFailed, trying.canRetry], [true, false]);
  const open = afterPhase(trying, "open");
  assert.deepEqual([open.hasFailed, open.canRetry], [false, false]);
});

test("trying again after the terminal was gone says so", () => {
  assert.deepEqual(texts([["gone", 4004], ["connecting"]]), [
    "This terminal no longer exists.",
    "Connecting…",
  ]);
});
