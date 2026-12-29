import assert from "node:assert/strict";
import { test } from "node:test";
import { measureExactWidths } from "./measureWidths.ts";

test("xterm.js gets the exact width of the characters that it measures", () => {
  let width = 250.453125;
  class Element {
    get offsetWidth() {
      return Math.round(width);
    }
    getBoundingClientRect() {
      return { width };
    }
  }
  const measured = new Element();
  const page = {
    querySelectorAll: (selector: string) =>
      selector === ".xterm-char-measure-element" ? [measured] : [],
  };
  assert.equal(measured.offsetWidth, 250);
  measureExactWidths(page as unknown as ParentNode);
  assert.equal(measured.offsetWidth, 250.453125);
  width = 0;
  assert.equal(measured.offsetWidth, 0);
});
