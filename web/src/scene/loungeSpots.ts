export interface LoungeSpot {
  position: [number, number, number];
  rotationY: number;
  seated: boolean;
}

export const LOUNGE_ORIGIN: [number, number, number] = [3.85, 0, -0.1];
export const SOFA_LOCAL: [number, number, number] = [0.2, 0, 0.55];
export const SOFA_ROT_Y = -0.18;

function sofaSeatWorld(localX: number, localZ: number): [number, number, number] {
  const cos = Math.cos(SOFA_ROT_Y);
  const sin = Math.sin(SOFA_ROT_Y);
  const wx = LOUNGE_ORIGIN[0] + SOFA_LOCAL[0] + localX * cos + localZ * sin;
  const wz = LOUNGE_ORIGIN[2] + SOFA_LOCAL[2] - localX * sin + localZ * cos;
  return [wx, 0.03, wz];
}

/** Number of spots that belong to the lounge furniture. The others get their own pouf. */
export const FURNITURE_SPOTS = 4;

/** Forward seat shift on circular poufs so bent knees drape cleanly over the rim. */
const POUF_SEAT_FORWARD = 0.09;

function poufSeat(x: number, z: number, rotationY: number): LoungeSpot {
  return {
    position: [
      x + POUF_SEAT_FORWARD * Math.sin(rotationY),
      0.02,
      z + POUF_SEAT_FORWARD * Math.cos(rotationY),
    ],
    rotationY,
    seated: true,
  };
}

/** Poufs at the front and right of the lounge, for x and z. */
export const POUF_SPOTS: [number, number][] = [
  [4.05, 3.3],
  [5.3, 3.3],
  [2.8, 3.3],
  [6.5, 1.6],
  [6.5, 0.3],
  [6.5, -1.0],
  [6.5, -2.3],
  [6.55, 3.3],
  [4.05, 4.6],
  [5.3, 4.6],
  [2.8, 4.6],
  [6.55, 4.6],
];

/**
 * Ordered lounge seats, one for every desk: the first two idle agents sit on the sofa, the third
 * on the lounge pouf, the fourth chills by the espresso bar, and the others get extra poufs.
 */
export const LOUNGE_SPOTS: LoungeSpot[] = [
  { position: sofaSeatWorld(-0.44, 0.22), rotationY: SOFA_ROT_Y, seated: true },
  { position: sofaSeatWorld(0.44, 0.22), rotationY: SOFA_ROT_Y, seated: true },
  poufSeat(LOUNGE_ORIGIN[0] - 0.95, LOUNGE_ORIGIN[2] + 1.45, 0.72),
  {
    position: [LOUNGE_ORIGIN[0] - 0.25, 0, LOUNGE_ORIGIN[2] - 1.2],
    rotationY: 0.2,
    seated: false,
  },
  ...POUF_SPOTS.map(([x, z]): LoungeSpot => poufSeat(x, z, 0.3)),
];
