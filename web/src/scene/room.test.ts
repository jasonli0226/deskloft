import assert from "node:assert/strict";
import test from "node:test";
import { LOUNGE_SPOTS } from "./loungeSpots.ts";
import {
  BASE_ROOM,
  CAMERA_FOV,
  deskCapacity,
  deskPositionForIndex,
  MAX_DESKS,
  MAX_PODS_PER_DESK,
  overviewCamera,
  OVERVIEW_CAMERA_POS,
  OVERVIEW_CAMERA_TARGET,
  roomBounds,
  roomForSlots,
  subagentPodPosition,
  type Vec3,
} from "./room.ts";

interface Box {
  name: string;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

function box(name: string, [x, , z]: Vec3, halfX: number, back: number, front: number): Box {
  return { name, minX: x - halfX, maxX: x + halfX, minZ: z - back, maxZ: z + front };
}

/** Sizes follow the models in DeskStation, SubagentPod and AgentAvatar. */
const deskBox = (slot: number) => box(`desk ${slot}`, deskPositionForIndex(slot), 0.91, 0.45, 0.88);
const podBox = (slot: number, child: number) =>
  box(`pod ${slot}/${child}`, subagentPodPosition(deskPositionForIndex(slot), child), 0.42, 0.36, 0.67);
const spotBox = (index: number) =>
  box(`spot ${index}`, LOUNGE_SPOTS[index].position, 0.4, 0.35, 0.35);

const overlaps = (a: Box, b: Box) =>
  a.minX < b.maxX && b.minX < a.maxX && a.minZ < b.maxZ && b.minZ < a.maxZ;

const slots = Array.from({ length: MAX_DESKS }, (_, i) => i);

test("everything fits into the room without overlaps, for every number of desks", () => {
  for (const highest of slots) {
    const room = roomForSlots(highest);
    const bounds = roomBounds(room);
    const used = slots.slice(0, highest + 1);
    const boxes = used.flatMap((slot) => [
      deskBox(slot),
      spotBox(slot),
      ...Array.from({ length: MAX_PODS_PER_DESK }, (_, child) => podBox(slot, child)),
    ]);
    boxes.forEach((a, i) => {
      const inside =
        a.minX >= bounds.minX && a.maxX <= bounds.maxX && a.minZ >= bounds.minZ && a.maxZ <= bounds.maxZ;
      assert.ok(inside, `${a.name} is outside the room for ${highest + 1} desks`);
      for (const b of boxes.slice(i + 1)) {
        assert.ok(!overlaps(a, b), `${a.name} overlaps ${b.name}`);
      }
    });
  }
});

test("the room starts at its original size and grows only when needed", () => {
  assert.deepEqual(roomForSlots(-1), BASE_ROOM);
  assert.deepEqual(roomForSlots(3), BASE_ROOM);
  let previous = 0;
  for (const highest of slots) {
    const capacity = deskCapacity(roomForSlots(highest));
    assert.ok(capacity > highest && capacity >= previous);
    previous = capacity;
  }
  assert.equal(deskCapacity(roomForSlots(MAX_DESKS - 1)), MAX_DESKS);
});

test("the smallest room keeps the original camera", () => {
  assert.deepEqual(overviewCamera(BASE_ROOM, 0.5), {
    position: OVERVIEW_CAMERA_POS,
    target: OVERVIEW_CAMERA_TARGET,
  });
});

test("the overview shows every desk and lounge spot, also in a narrow window", () => {
  const subtract = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a: Vec3, b: Vec3): Vec3 => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
  const unit = (a: Vec3): Vec3 => {
    const length = Math.hypot(...a);
    return [a[0] / length, a[1] / length, a[2] / length];
  };

  for (const highest of [5, 7, 11, 15]) {
    for (const aspect of [0.8, 16 / 9, 2.4]) {
      const { position, target } = overviewCamera(roomForSlots(highest), aspect);
      const forward = unit(subtract(target, position));
      const right = unit(cross(forward, [0, 1, 0]));
      const up = cross(right, forward);
      const tanV = Math.tan((CAMERA_FOV * Math.PI) / 360);
      const points = slots
        .slice(0, highest + 1)
        .flatMap((slot) => [deskPositionForIndex(slot), LOUNGE_SPOTS[slot].position])
        .flatMap(([x, , z]): Vec3[] => [[x, 0, z], [x, 2, z]]);
      for (const point of points) {
        const offset = subtract(point, position);
        const depth = dot(offset, forward);
        assert.ok(depth > 0);
        assert.ok(Math.abs(dot(offset, right)) < depth * tanV * aspect, `${highest} ${aspect} x`);
        assert.ok(Math.abs(dot(offset, up)) < depth * tanV, `${highest} ${aspect} y`);
      }
    }
  }
});

test("the overview camera stays finite while the window has no width", () => {
  const { position } = overviewCamera(roomForSlots(15), 0);
  assert.ok(position.every(Number.isFinite));
});
