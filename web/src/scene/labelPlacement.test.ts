import assert from "node:assert/strict";
import { test } from "node:test";
import { LABEL_GAP, placeLabels, POLE_INSET, type PlacedLabel } from "./labelPlacement.ts";

const viewport = { width: 1440, height: 860 };

function label(id: string, x: number, y: number, more: Partial<PlacedLabel> = {}): PlacedLabel {
  return { id, desk: "m0", fixed: false, x, y, width: 165, height: 26, ...more };
}

const main = label("m0", 533, 250, { fixed: true, width: 181, height: 57 });
/** Where the sub-agents of a desk are in the overview, in a 1440 x 860 window. */
const subagents = [
  label("a0", 431, 248),
  label("a1", 483, 231),
  label("a2", 595, 244),
  label("a3", 372, 266),
  label("a4", 541, 236),
  label("a5", 651, 253),
];

function boxes(labels: PlacedLabel[], view = viewport) {
  const offsets = placeLabels(labels, view);
  return labels.map((l) => {
    const { x, y } = offsets.get(l.id)!;
    const left = l.x + x - l.width / 2;
    const bottom = l.y + y;
    return { id: l.id, left, right: left + l.width, top: bottom - l.height, bottom };
  });
}

function overlaps(labels: PlacedLabel[], view = viewport): string[] {
  const all = boxes(labels, view);
  return all.flatMap((a, i) =>
    all
      .slice(i + 1)
      .filter(
        (b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
      )
      .map((b) => `${a.id}/${b.id}`)
  );
}

test("a label that covers nothing stays above its agent", () => {
  const offsets = placeLabels([main, label("a0", 200, 250)], viewport);
  assert.deepEqual(offsets.get("a0"), { x: 0, y: 0 });
});

test("labels of one desk do not cover each other", () => {
  assert.deepEqual(overlaps([main, ...subagents.slice(0, 3)]), []);
  assert.deepEqual(overlaps([main, ...subagents]), []);
});

test("a large label of a sub-agent that needs approval gets its own space", () => {
  const urgent = { ...subagents[1], width: 320, height: 59 };
  assert.deepEqual(overlaps([main, urgent, ...subagents.filter((s) => s.id !== "a1")]), []);
});

test("labels of agents at the same point do not cover each other", () => {
  const same = ["a", "b", "c", "d", "e", "f"].map((id) => label(id, 533, 250));
  assert.deepEqual(overlaps([main, ...same]), []);
});

test("main labels never move", () => {
  const other = label("m1", 540, 255, { desk: "m1", fixed: true });
  const offsets = placeLabels([main, other, ...subagents], viewport);
  assert.deepEqual(offsets.get("m0"), { x: 0, y: 0 });
  assert.deepEqual(offsets.get("m1"), { x: 0, y: 0 });
});

test("labels only move up, and stay over their agent so that a vertical pole reaches it", () => {
  const offsets = placeLabels([main, ...subagents], viewport);
  for (const { id, width } of subagents) {
    const { x, y } = offsets.get(id)!;
    assert.ok(y <= 0);
    assert.ok(Math.abs(x) <= width / 2 - POLE_INSET, `${id} moved ${x}`);
  }
});

test("labels keep a gap", () => {
  const [, a] = boxes([main, label("a", 533, 250)]);
  assert.equal(a.bottom, main.y - main.height - LABEL_GAP);
});

test("a label avoids the main label of another desk if there is space", () => {
  const above = label("m1", 533, 185, { desk: "m1", fixed: true });
  assert.deepEqual(overlaps([main, above, label("a", 533, 250)]), []);
});

test("a label does not leave the window to the side", () => {
  const narrow = { width: 300, height: 860 };
  const placed = boxes([label("m0", 100, 250, { fixed: true }), label("a", 100, 250)], narrow);
  assert.ok(placed[1].left >= 0);
});

test("the order of the labels does not change their places", () => {
  const labels = [main, ...subagents];
  const forward = placeLabels(labels, viewport);
  const backward = placeLabels([...labels].reverse(), viewport);
  for (const { id } of labels) assert.deepEqual(forward.get(id), backward.get(id));
});
