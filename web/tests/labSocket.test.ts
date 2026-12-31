import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { HEARTBEAT_INTERVAL_MS, SILENCE_LIMIT_MS } from "../src/silenceWatch.ts";
import { connectLabSocket, useLabStore } from "../src/store.ts";

const LONGEST_FIRST_RETRY_MS = 1500;
const SNAPSHOT = { kind: "snapshot", sessions: [], demo_mode: false };
const HEARTBEAT = { kind: "heartbeat" };

/** Like a browser socket on a dead network: `close()` alone reports nothing. */
class FakeSocket {
  static all: FakeSocket[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  closeCalls = 0;

  constructor() {
    FakeSocket.all.push(this);
  }
  close() {
    this.closeCalls += 1;
  }
  receive(message: object) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
}

const store = () => useLabStore.getState();
const sockets = () => FakeSocket.all.length;
const latest = () => FakeSocket.all[FakeSocket.all.length - 1];
const globals = globalThis as unknown as Record<string, unknown>;
const original = { window: globals.window, WebSocket: globals.WebSocket, fetch: globals.fetch };
let disconnect: () => void;

/** Opens the latest socket the way a hub with heartbeats does. */
function openWithHeartbeat() {
  latest().onopen?.();
  latest().receive(SNAPSHOT);
  latest().receive(HEARTBEAT);
}

beforeEach(() => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  FakeSocket.all = [];
  globals.WebSocket = FakeSocket;
  globals.fetch = async () => ({ status: 200 });
  globals.window = {
    location: { protocol: "http:", host: "loft.example", href: "http://loft.example/" },
    sessionStorage: { getItem: () => null },
    setTimeout: (run: () => void, ms: number) => setTimeout(run, ms),
    clearTimeout: (timer: NodeJS.Timeout) => clearTimeout(timer),
  };
  useLabStore.setState({ connected: false, lostAt: null, sessions: {} });
  disconnect = connectLabSocket();
});

afterEach(() => {
  disconnect();
  mock.timers.reset();
  Object.assign(globals, original);
});

test("a connection that goes silent is lost, and the page reconnects", () => {
  openWithHeartbeat();
  const lastHeardAt = Date.now();
  mock.timers.tick(SILENCE_LIMIT_MS - 1);
  assert.equal(store().connected, true);

  mock.timers.tick(1);
  assert.equal(store().connected, false);
  assert.equal(store().lostAt, lastHeardAt, "the data is as old as the last frame");
  assert.equal(latest().closeCalls, 1);

  mock.timers.tick(LONGEST_FIRST_RETRY_MS);
  assert.equal(sockets(), 2);
  openWithHeartbeat();
  assert.equal(store().connected, true);
  assert.equal(store().lostAt, null);
});

test("any frame is a sign of life, also one that the page cannot read", () => {
  openWithHeartbeat();
  const frames = [
    () => latest().receive(HEARTBEAT),
    () => latest().receive({ kind: "session_removed", session_id: "s1" }),
    () => latest().onmessage?.({ data: "not json" }),
  ];
  for (const send of frames) {
    mock.timers.tick(SILENCE_LIMIT_MS - 1);
    send();
  }
  mock.timers.tick(SILENCE_LIMIT_MS - 1);
  assert.equal(store().connected, true);
  assert.equal(sockets(), 1);
});

test("a heartbeat does not touch the sessions", () => {
  openWithHeartbeat();
  const { sessions } = store();
  latest().receive(HEARTBEAT);
  assert.equal(store().sessions, sessions);
});

test("an older hub without heartbeats may stay silent", () => {
  latest().onopen?.();
  latest().receive(SNAPSHOT);
  mock.timers.tick(SILENCE_LIMIT_MS * 100);
  latest().receive({ kind: "session_removed", session_id: "s1" });
  mock.timers.tick(SILENCE_LIMIT_MS * 100);
  assert.equal(store().connected, true);
  assert.equal(sockets(), 1);
});

test("after a hub was replaced by an older one, silence is fine again", () => {
  openWithHeartbeat();
  latest().onclose?.();
  mock.timers.tick(0);
  return Promise.resolve().then(() => {
    mock.timers.tick(LONGEST_FIRST_RETRY_MS);
    assert.equal(sockets(), 2);
    latest().onopen?.();
    latest().receive(SNAPSHOT);
    mock.timers.tick(SILENCE_LIMIT_MS * 10);
    assert.equal(store().connected, true);
    assert.equal(sockets(), 2);
  });
});

test("an attempt that never opens, or opens without a frame, is given up", () => {
  mock.timers.tick(SILENCE_LIMIT_MS);
  assert.equal(latest().closeCalls, 1);
  mock.timers.tick(LONGEST_FIRST_RETRY_MS);
  assert.equal(sockets(), 2);

  latest().onopen?.();
  mock.timers.tick(SILENCE_LIMIT_MS);
  assert.equal(store().connected, false);
  mock.timers.tick(LONGEST_FIRST_RETRY_MS);
  assert.equal(sockets(), 3);
});

test("late events of an abandoned socket do not reach the new connection", () => {
  openWithHeartbeat();
  const old = latest();
  const { onopen, onmessage, onclose } = old;
  mock.timers.tick(SILENCE_LIMIT_MS);
  mock.timers.tick(LONGEST_FIRST_RETRY_MS);
  latest().onopen?.();
  latest().receive({ ...SNAPSHOT, demo_mode: true });
  latest().receive(HEARTBEAT);

  // Also the handlers that the browser may have taken before they were removed.
  for (const late of [onmessage, old.onmessage]) late?.({ data: JSON.stringify(SNAPSHOT) });
  for (const late of [onclose, old.onclose, onopen, old.onopen]) late?.();
  mock.timers.tick(LONGEST_FIRST_RETRY_MS);
  assert.equal(store().demoMode, true);
  assert.equal(store().connected, true);
  assert.equal(sockets(), 2);
});

test("a socket that closes takes its timer along", async () => {
  openWithHeartbeat();
  latest().onclose?.();
  await Promise.resolve();
  mock.timers.tick(LONGEST_FIRST_RETRY_MS);
  openWithHeartbeat();
  mock.timers.tick(SILENCE_LIMIT_MS - 1);
  assert.equal(store().connected, true);
  assert.equal(sockets(), 2);
});

test("disconnecting stops the timer and ignores the old socket", () => {
  openWithHeartbeat();
  const { onclose } = latest();
  disconnect();
  assert.equal(latest().closeCalls, 1);
  assert.equal(store().connected, false);

  useLabStore.setState({ connected: true });
  onclose?.();
  mock.timers.tick(SILENCE_LIMIT_MS * 10);
  assert.equal(store().connected, true);
  assert.equal(sockets(), 1);
});

test("heartbeats at the interval of the hub keep the connection", () => {
  openWithHeartbeat();
  for (let beat = 0; beat < 20; beat += 1) {
    mock.timers.tick(HEARTBEAT_INTERVAL_MS);
    latest().receive(HEARTBEAT);
  }
  assert.equal(sockets(), 1);
});
