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

/** Poufs at the front and right of the lounge, for x and z. */
const POUF_SPOTS: [number, number][] = [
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
  { position: sofaSeatWorld(-0.44, 0.08), rotationY: SOFA_ROT_Y, seated: true },
  { position: sofaSeatWorld(0.44, 0.08), rotationY: SOFA_ROT_Y, seated: true },
  {
    position: [LOUNGE_ORIGIN[0] - 0.95, 0.02, LOUNGE_ORIGIN[2] + 1.45],
    rotationY: 0.72,
    seated: true,
  },
  {
    position: [LOUNGE_ORIGIN[0] - 0.25, 0, LOUNGE_ORIGIN[2] - 1.2],
    rotationY: 0.2,
    seated: false,
  },
  ...POUF_SPOTS.map(([x, z]): LoungeSpot => ({
    position: [x, 0.02, z],
    rotationY: 0.3,
    seated: true,
  })),
];
