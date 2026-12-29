import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import type { ControlStatus } from "./controlApi.ts";
import {
  MAX_INPUT_BYTES,
  MAX_UNSHOWN_BYTES,
  nextPhase,
  openTerminal,
  splitInput,
  type TerminalPhase,
} from "./terminalSocket.ts";

const HUB_FRAME_LIMIT = 64 * 1024;
const READY: ControlStatus = {
  kind: "ready",
  tmux: true,
  agents: [],
  recentFolders: [],
  terminals: [],
};
const REFUSED: ControlStatus = { kind: "unauthorized" };
const UNREACHABLE: ControlStatus = { kind: "unreachable" };

test("splitInput keeps characters whole", () => {
  const text = "ab😀é漢";
  for (let limit = 4; limit <= 12; limit += 1) {
    const parts = splitInput(text, limit);
    const strict = new TextDecoder("utf-8", { fatal: true });
    assert.equal(parts.map((part) => strict.decode(part)).join(""), text);
    assert.ok(parts.every((part) => part.length <= limit));
  }
  assert.deepEqual(splitInput("", 4), []);
});

test("large pastes stay below 64 KiB per frame", () => {
  const text = "x" + "😀".repeat(100_000);
  const parts = splitInput(text, MAX_INPUT_BYTES);
  assert.ok(parts.length > 1);
  assert.ok(parts.every((part) => part.length < HUB_FRAME_LIMIT));
  assert.equal(new TextDecoder().decode(Buffer.concat(parts)), text);
});

test("nextPhase follows the close code and the hub's answer", () => {
  assert.equal(nextPhase(4004, true, READY), "gone");
  assert.equal(nextPhase(4008, true, READY), "reconnecting");
  assert.equal(nextPhase(1001, true, UNREACHABLE), "reconnecting");
  assert.equal(nextPhase(1006, false, REFUSED), "unauthorized");
  assert.equal(nextPhase(1006, false, UNREACHABLE), "reconnecting");
  assert.equal(nextPhase(1006, false, READY), "reconnecting");
  assert.equal(nextPhase(1006, false, { kind: "off" }), "gone");
});

test("a socket that was open says nothing about the token", () => {
  assert.equal(nextPhase(1006, true, REFUSED), "reconnecting");
});

class FakeSocket {
  static readonly all: FakeSocket[] = [];
  readyState = 0;
  sent: (string | Uint8Array)[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  constructor() {
    FakeSocket.all.push(this);
  }
  send(data: string | Uint8Array) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 2;
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  output(size = 1) {
    this.onmessage?.({ data: new Uint8Array(size).buffer });
  }
  end(code: number) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

const DELAY_MS = 1000;
let answer: ControlStatus | Promise<ControlStatus> = READY;
let asked = 0;
let phases: TerminalPhase[] = [];
let shown: (() => void)[] = [];
let attempts: number[] = [];

const latest = () => FakeSocket.all[FakeSocket.all.length - 1];
const settle = async () => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};

function connect() {
  const view = {
    size: () => ({ cols: 80, rows: 24 }),
    onPhase: (phase: TerminalPhase) => phases.push(phase),
    onOutput: (_bytes: Uint8Array, done: () => void) => shown.push(done),
  };
  return openTerminal(view, {
    createSocket: () => new FakeSocket() as unknown as WebSocket,
    askStatus: async () => {
      asked += 1;
      return answer;
    },
    delayMs: (attempt) => {
      attempts.push(attempt);
      return DELAY_MS;
    },
  });
}

beforeEach(() => {
  mock.timers.enable({ apis: ["setTimeout"] });
  FakeSocket.all.length = 0;
  answer = READY;
  asked = 0;
  phases = [];
  shown = [];
  attempts = [];
});
afterEach(() => mock.timers.reset());

test("sends the size first, and input only once the screen is shown", () => {
  const connection = connect();
  latest().open();
  connection.send("lost");
  latest().output();
  connection.send("é");
  connection.resize({ cols: 100, rows: 30 });
  const [first, input, second] = latest().sent;
  assert.deepEqual(JSON.parse(first as string), { type: "resize", cols: 80, rows: 24 });
  assert.deepEqual([...(input as Uint8Array)], [0xc3, 0xa9]);
  assert.deepEqual(JSON.parse(second as string), { type: "resize", cols: 100, rows: 30 });
  assert.equal(latest().sent.length, 3);
  assert.deepEqual(phases, ["connecting", "open"]);
});

test("input typed while disconnected is not sent later", async () => {
  const connection = connect();
  latest().open();
  latest().output();
  latest().end(4008);
  await settle();
  connection.send("y\r");
  mock.timers.tick(DELAY_MS);
  latest().open();
  latest().output();
  assert.equal(latest().sent.length, 1);
});

test("reconnects after a delay, and waits longer while nothing is shown", async () => {
  connect();
  for (let i = 0; i < 3; i += 1) {
    latest().open();
    latest().end(4009);
    await settle();
    assert.equal(FakeSocket.all.length, i + 1);
    mock.timers.tick(DELAY_MS);
    assert.equal(FakeSocket.all.length, i + 2);
  }
  latest().open();
  latest().output();
  latest().end(4008);
  await settle();
  assert.deepEqual(attempts, [0, 1, 2, 0]);
  assert.equal(asked, 0);
});

test("shows each attempt, so that a button to connect now can wait for it", async () => {
  let reply = (_status: ControlStatus) => {};
  answer = new Promise((resolve) => (reply = resolve));
  connect();
  latest().open();
  latest().end(1001);
  await settle();
  assert.equal(phases.at(-1), "reconnecting");
  mock.timers.tick(DELAY_MS);
  assert.equal(phases.at(-1), "connecting");
  latest().end(1006);
  await settle();
  assert.equal(phases.at(-1), "connecting");
  reply(UNREACHABLE);
  await settle();
  assert.equal(phases.at(-1), "reconnecting");
});

test("stops when the hub refuses the token", async () => {
  connect();
  answer = REFUSED;
  latest().end(1006);
  await settle();
  mock.timers.tick(DELAY_MS * 100);
  assert.equal(FakeSocket.all.length, 1);
  assert.equal(phases.at(-1), "unauthorized");
});

test("asks the hub when there is no token", async () => {
  answer = REFUSED;
  openTerminal(
    { size: () => ({ cols: 80, rows: 24 }), onPhase: (phase) => phases.push(phase), onOutput() {} },
    { createSocket: () => null, askStatus: async () => answer, delayMs: () => DELAY_MS }
  );
  await settle();
  assert.deepEqual(phases, ["connecting", "unauthorized"]);
});

test("stops when the terminal is gone, until asked to try again", async () => {
  const connection = connect();
  latest().open();
  latest().end(4004);
  await settle();
  mock.timers.tick(DELAY_MS * 100);
  assert.equal(FakeSocket.all.length, 1);
  assert.equal(phases.at(-1), "gone");
  connection.retry();
  connection.retry();
  assert.equal(FakeSocket.all.length, 2);
});

test("retry replaces the waiting attempt", async () => {
  const connection = connect();
  latest().open();
  latest().end(1001);
  await settle();
  connection.retry();
  mock.timers.tick(DELAY_MS * 2);
  assert.equal(FakeSocket.all.length, 2);
});

test("stops when closed, also while waiting or asking the hub", async () => {
  const waiting = connect();
  latest().open();
  latest().end(1001);
  await settle();
  waiting.close();
  mock.timers.tick(DELAY_MS * 2);
  assert.equal(FakeSocket.all.length, 1);

  let reply = (_status: ControlStatus) => {};
  answer = new Promise((resolve) => (reply = resolve));
  const asking = connect();
  latest().end(1006);
  asking.close();
  const before = phases.length;
  reply(READY);
  await settle();
  mock.timers.tick(DELAY_MS * 2);
  assert.equal(FakeSocket.all.length, 2);
  assert.equal(phases.length, before);
});

test("starts over when output arrives much faster than it is shown", () => {
  connect();
  latest().open();
  latest().output(MAX_UNSHOWN_BYTES);
  assert.equal(latest().readyState, 1);
  shown[0]();
  latest().output(MAX_UNSHOWN_BYTES);
  assert.equal(latest().readyState, 1);
  latest().output(1);
  assert.equal(latest().readyState, 2);
  latest().output(1);
  assert.equal(shown.length, 3);
});
