import assert from "node:assert/strict";
import test from "node:test";
import {
  NENDOROID_HAIR_LOCKS,
  buildHairLockGeometry,
  hairLockProfile,
} from "./hairGeometry.ts";

test("hairLockProfile closes cleanly at root and tip and swells smoothly in between", () => {
  assert.equal(hairLockProfile(0), 0);
  assert.equal(hairLockProfile(1), 0);
  const mid = hairLockProfile(0.35);
  assert.ok(mid > 0.85, `expected full swell near t=0.35, got ${mid}`);
  assert.ok(hairLockProfile(0.85) < mid, "lock should taper toward the tip");
});

test("every curated Nendoroid hair lock builds valid finite geometry with normals", () => {
  assert.ok(NENDOROID_HAIR_LOCKS.length >= 6);
  for (const spec of NENDOROID_HAIR_LOCKS) {
    const geom = buildHairLockGeometry(spec, 12, 8);
    const pos = geom.getAttribute("position");
    const norm = geom.getAttribute("normal");
    assert.ok(pos && pos.count > 0);
    assert.ok(norm && norm.count === pos.count);
    for (let i = 0; i < pos.count; i += 1) {
      assert.ok(Number.isFinite(pos.getX(i)));
      assert.ok(Number.isFinite(pos.getY(i)));
      assert.ok(Number.isFinite(pos.getZ(i)));
    }
    geom.dispose();
  }
});
