import assert from "node:assert/strict";
import { test } from "node:test";
import { tabForKey, widthForKey } from "./tabKeys.ts";

test("arrow keys move through the tabs and around the ends", () => {
  assert.equal(tabForKey("ArrowRight", 0, 3), 1);
  assert.equal(tabForKey("ArrowRight", 2, 3), 0);
  assert.equal(tabForKey("ArrowLeft", 0, 3), 2);
  assert.equal(tabForKey("Home", 2, 3), 0);
  assert.equal(tabForKey("End", 0, 3), 2);
  assert.equal(tabForKey("Enter", 0, 3), null);
  assert.equal(tabForKey("ArrowRight", -1, 3), null);
});

test("the handle on the left edge widens the panel to the left, within the limits", () => {
  const limits = { min: 380, max: 780 };
  assert.equal(widthForKey("ArrowLeft", 480, limits), 500);
  assert.equal(widthForKey("ArrowRight", 480, limits), 460);
  assert.equal(widthForKey("ArrowLeft", 775, limits), 780);
  assert.equal(widthForKey("ArrowRight", 385, limits), 380);
  assert.equal(widthForKey("Home", 480, limits), 380);
  assert.equal(widthForKey("End", 480, limits), 780);
  assert.equal(widthForKey(" ", 480, limits), null);
});
