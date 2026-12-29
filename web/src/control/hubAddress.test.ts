import assert from "node:assert/strict";
import { test } from "node:test";
import { saferAddress } from "./hubAddress.ts";

test("advises 127.0.0.1 only for a page opened through localhost", () => {
  const at = (href: string) => saferAddress(new URL(href));
  assert.equal(at("http://localhost:4517/?token=secret#x"), "http://127.0.0.1:4517");
  assert.equal(at("http://LOCALHOST/"), "http://127.0.0.1");
  assert.equal(at("http://127.0.0.1:4517/"), null);
  assert.equal(at("http://localhost.example.com:4517/"), null);
});
