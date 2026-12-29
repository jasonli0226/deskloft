/** Geometry of the loft: how the room grows, and where desks, pods and the camera go. */

export type Vec3 = [number, number, number];

/** Extra desk columns on the left and rows at the front, compared to the smallest room. */
export interface Room {
  extraColumns: number;
  extraRows: number;
}

export interface RoomBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export const MAX_DESKS = 16;
export const MAX_PODS_PER_DESK = 6;
export const BASE_ROOM: Room = { extraColumns: 0, extraRows: 0 };
export const DESK_SPACING_X = 3.55;
export const DESK_SPACING_Z = 3.45;
export const BASE_FLOOR = { width: 16.2, depth: 11.4 };

export const OVERVIEW_CAMERA_POS: Vec3 = [5.4, 5.4, 8.6];
export const OVERVIEW_CAMERA_TARGET: Vec3 = [0.25, 0.8, -0.25];
export const CAMERA_FOV = 42;

/** Column and row of every desk. Columns grow to the left and rows to the front. */
const DESK_CELLS: [column: number, row: number][] = [
  [0, 0], [1, 0], [0, 1], [1, 1],
  [-1, 0], [-1, 1],
  [-2, 0], [-2, 1],
  [1, 2], [0, 2], [-1, 2], [-2, 2],
  [1, 3], [0, 3], [-1, 3], [-2, 3],
];

/** Room sizes from small to large, with the number of leading desk cells that fit. */
const ROOM_SIZES: { capacity: number; room: Room }[] = [
  { capacity: 4, room: BASE_ROOM },
  { capacity: 6, room: { extraColumns: 1, extraRows: 0 } },
  { capacity: 8, room: { extraColumns: 2, extraRows: 0 } },
  { capacity: 12, room: { extraColumns: 2, extraRows: 1 } },
  { capacity: MAX_DESKS, room: { extraColumns: 2, extraRows: 2 } },
];

/** The smallest room that contains the desk slot. Use -1 for a room without desks. */
export function roomForSlots(highestSlot: number): Room {
  const size = ROOM_SIZES.find(({ capacity }) => highestSlot < capacity);
  return (size ?? ROOM_SIZES[ROOM_SIZES.length - 1]).room;
}

export function deskCapacity(room: Room): number {
  const size = ROOM_SIZES.find(
    (s) => s.room.extraColumns === room.extraColumns && s.room.extraRows === room.extraRows
  );
  return size?.capacity ?? MAX_DESKS;
}

/** How far the left wall and the front edge move out. */
export function roomGrowth(room: Room): { left: number; front: number } {
  return {
    left: room.extraColumns * DESK_SPACING_X,
    front: room.extraRows * DESK_SPACING_Z,
  };
}

/** Floor area between the walls and the open edges. */
export function roomBounds(room: Room): RoomBounds {
  const { left, front } = roomGrowth(room);
  return {
    minX: -7.8 - left,
    maxX: BASE_FLOOR.width / 2,
    minZ: -5.4,
    maxZ: BASE_FLOOR.depth / 2 + front,
  };
}

export function deskPositionForIndex(index: number): Vec3 {
  const [column, row] = DESK_CELLS[index];
  const stagger = row % 2 === 1 ? 0.35 : 0;
  return [
    (column - 0.5) * DESK_SPACING_X - 1.65 + stagger,
    0,
    (row - 0.5) * DESK_SPACING_Z - 0.1,
  ];
}

/** Three pods stand in the aisle to the left of the desk and three behind the chair. */
const POD_OFFSETS: Vec3[] = [
  [-DESK_SPACING_X / 2, 0, -0.05],
  [-DESK_SPACING_X / 2, 0, -1.09],
  [0, 0, -1.28],
  [-DESK_SPACING_X / 2, 0, 0.99],
  [-0.9, 0, -1.28],
  [0.9, 0, -1.28],
];

export function subagentPodPosition(parentPos: Vec3, childIndex: number): Vec3 {
  const [x, y, z] = POD_OFFSETS[childIndex];
  return [parentPos[0] + x, parentPos[1] + y, parentPos[2] + z];
}

/** Part of the half view that the content may fill, so that the HUD does not cover it. */
const FRAME_FILL = 0.94;
const CONTENT_HEIGHT = 2.2;
/** Keeps the distance finite while the window has no width. */
const MIN_ASPECT = 0.2;

/** Looks from the original direction, from far enough away to see the whole room. */
export function overviewCamera(room: Room, aspect: number): { position: Vec3; target: Vec3 } {
  if (deskCapacity(room) === deskCapacity(BASE_ROOM)) {
    return { position: OVERVIEW_CAMERA_POS, target: OVERVIEW_CAMERA_TARGET };
  }
  const { left, front } = roomGrowth(room);
  const target: Vec3 = [
    OVERVIEW_CAMERA_TARGET[0] - left / 2,
    OVERVIEW_CAMERA_TARGET[1],
    OVERVIEW_CAMERA_TARGET[2] + front / 2,
  ];

  // Unit vectors of the camera: towards the viewer, to the right, and up.
  const back = normalize(subtract(OVERVIEW_CAMERA_POS, OVERVIEW_CAMERA_TARGET));
  const right = normalize([back[2], 0, -back[0]]);
  const up: Vec3 = [
    back[1] * right[2] - back[2] * right[1],
    back[2] * right[0] - back[0] * right[2],
    back[0] * right[1] - back[1] * right[0],
  ];
  const tanY = Math.tan((CAMERA_FOV * Math.PI) / 360) * FRAME_FILL;
  const tanX = tanY * Math.max(MIN_ASPECT, aspect);

  const distances = contentCorners(left, front).map((corner) => {
    const offset = subtract(corner, target);
    const towardsViewer = dot(offset, back);
    return (
      towardsViewer +
      Math.max(Math.abs(dot(offset, right)) / tanX, Math.abs(dot(offset, up)) / tanY)
    );
  });
  const distance = Math.max(...distances);
  return {
    position: [
      target[0] + back[0] * distance,
      target[1] + back[1] * distance,
      target[2] + back[2] * distance,
    ],
    target,
  };
}

/** Corners of the box around all desks, pods and lounge spots. */
function contentCorners(left: number, front: number): Vec3[] {
  const corners: Vec3[] = [];
  for (const x of [-5.7 - left, 6.9]) {
    for (const z of [-4.5, 2.6 + Math.max(front, DESK_SPACING_Z - 1.1)]) {
      for (const y of [0, CONTENT_HEIGHT]) corners.push([x, y, z]);
    }
  }
  return corners;
}

function subtract(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function normalize(a: Vec3): Vec3 {
  const length = Math.hypot(...a);
  return [a[0] / length, a[1] / length, a[2] / length];
}
