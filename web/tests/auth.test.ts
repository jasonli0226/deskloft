import assert from "node:assert/strict";
import { test } from "node:test";
import { socketProtocols, splitTokenFromUrl } from "../src/auth.ts";

test("sends the token as a hex subprotocol next to the real one", () => {
  assert.deepEqual(socketProtocols("t0k,en é"), [
    "deskloft.v1",
    "deskloft.token.74306b2c656e20c3a9",
  ]);
});

test("offers no subprotocol without a token", () => {
  assert.deepEqual(socketProtocols(null), []);
});

test("takes the token out of old links and keeps the rest", () => {
  assert.deepEqual(splitTokenFromUrl("http://h:4517/?a=1&token=t%2Bk#x"), {
    token: "t+k",
    cleanUrl: "/?a=1#x",
  });
  assert.deepEqual(splitTokenFromUrl("http://h:4517/?token=t"), { token: "t", cleanUrl: "/" });
});

test("leaves other links alone", () => {
  assert.deepEqual(splitTokenFromUrl("http://h:4517/?a=1"), { token: null, cleanUrl: null });
  assert.deepEqual(splitTokenFromUrl("http://h:4517/?token="), { token: null, cleanUrl: "/" });
});
