export type TorsoPoint = readonly [radius: number, y: number];

interface ProfileKnot {
  readonly y: number;
  readonly r: number;
}

/**
 * Clean minimal vinyl-toy chibi torso profile (revolved around Y and scaled in Z
 * by TORSO_DEPTH_RATIO). Broad upper chest seats the articulated shoulder spheres
 * smoothly while the rounded pelvis clears seated thighs and chairs.
 */
export const TORSO_BOTTOM_Y = 0.405;
export const TORSO_TOP_Y = 0.892;
export const TORSO_DEPTH_RATIO = 0.86;

export const TORSO_COLLAR_Y = 0.855;
export const TORSO_COLLAR_TUBE = 0.015;
export const TORSO_HEM_Y = 0.53;
export const TORSO_HEM_TUBE = 0.0085;

const PROFILE_KNOTS: readonly ProfileKnot[] = [
  { y: TORSO_BOTTOM_Y, r: 0 },
  { y: 0.41, r: 0.078 },
  { y: 0.425, r: 0.122 },
  { y: 0.45, r: 0.15 },
  { y: 0.49, r: 0.194 },
  { y: TORSO_HEM_Y, r: 0.217 },
  { y: 0.585, r: 0.216 },
  { y: 0.66, r: 0.218 },
  { y: 0.73, r: 0.222 },
  { y: 0.77, r: 0.22 },
  { y: 0.8, r: 0.202 },
  { y: 0.83, r: 0.168 },
  { y: TORSO_COLLAR_Y, r: 0.138 },
  { y: 0.878, r: 0.116 },
  { y: TORSO_TOP_Y, r: 0 },
];

/** Monotone cubic Hermite tangents (Fritsch-Carlson) so clearcoat normals never ripple. */
function computeTangents(knots: readonly ProfileKnot[]): number[] {
  const n = knots.length;
  const secants: number[] = [];
  for (let i = 0; i < n - 1; i += 1) {
    secants.push((knots[i + 1].r - knots[i].r) / (knots[i + 1].y - knots[i].y));
  }

  const m = new Array<number>(n).fill(0);
  m[0] = secants[0];
  m[n - 1] = secants[n - 2];
  for (let i = 1; i < n - 1; i += 1) {
    const prev = secants[i - 1];
    const next = secants[i];
    if (prev === 0 || next === 0 || prev * next < 0) {
      m[i] = 0;
    } else {
      m[i] = (prev + next) * 0.5;
    }
  }
  return m;
}

const PROFILE_TANGENTS = computeTangents(PROFILE_KNOTS);

/** Evaluates the sculpted torso X-radius at height y (0 outside [TORSO_BOTTOM_Y, TORSO_TOP_Y]). */
export function torsoRadiusAtY(y: number): number {
  if (y <= TORSO_BOTTOM_Y || y >= TORSO_TOP_Y) return 0;

  for (let i = 0; i < PROFILE_KNOTS.length - 1; i += 1) {
    const a = PROFILE_KNOTS[i];
    const b = PROFILE_KNOTS[i + 1];
    if (y >= a.y && y <= b.y) {
      const h = b.y - a.y;
      const t = (y - a.y) / h;
      const t2 = t * t;
      const t3 = t2 * t;
      const h00 = 2 * t3 - 3 * t2 + 1;
      const h10 = t3 - 2 * t2 + t;
      const h01 = -2 * t3 + 3 * t2;
      const h11 = t3 - t2;
      const r =
        h00 * a.r +
        h10 * h * PROFILE_TANGENTS[i] +
        h01 * b.r +
        h11 * h * PROFILE_TANGENTS[i + 1];
      return Math.max(0, r);
    }
  }
  return 0;
}

/** Elliptical torso surface X coordinate at height y and forward/back offset z. */
export function torsoSurfaceXAt(y: number, z: number): number {
  const rx = torsoRadiusAtY(y);
  if (rx <= 0) return 0;
  const rz = rx * TORSO_DEPTH_RATIO;
  const ratio = z / rz;
  if (Math.abs(ratio) >= 1) return 0;
  return rx * Math.sqrt(1 - ratio * ratio);
}

export const TORSO_COLLAR_RADIUS = torsoRadiusAtY(TORSO_COLLAR_Y) + 0.002;
export const TORSO_HEM_RADIUS = torsoRadiusAtY(TORSO_HEM_Y) + 0.001;

/** Returns smoothly sampled [radius, y] profile points for Three.js LatheGeometry. */
export function sampleTorsoProfile(subdivisionsPerSegment = 3): TorsoPoint[] {
  const steps = Math.max(1, Math.floor(subdivisionsPerSegment));
  const points: TorsoPoint[] = [[0, TORSO_BOTTOM_Y]];

  for (let i = 0; i < PROFILE_KNOTS.length - 1; i += 1) {
    const a = PROFILE_KNOTS[i];
    const b = PROFILE_KNOTS[i + 1];
    for (let s = 1; s <= steps; s += 1) {
      const isLastPoint = i === PROFILE_KNOTS.length - 2 && s === steps;
      if (isLastPoint) {
        points.push([0, TORSO_TOP_Y]);
      } else {
        const y = a.y + ((b.y - a.y) * s) / steps;
        points.push([torsoRadiusAtY(y), y]);
      }
    }
  }

  return points;
}
