import * as THREE from "three";

export interface HairLockSpec {
  /** Control points along the center spine of the hair lock (root -> mid -> tip). */
  readonly points: readonly (readonly [number, number, number])[];
  /** Base width (left-right half-radius) at the fullest part of the lock. */
  readonly width: number;
  /** Thickness (front-back half-radius) so the lock hugs the head cleanly. */
  readonly thickness: number;
}

/**
 * Smooth stylized anime/Nendoroid hair-lock taper profile:
 * starts rounded at the root, swells fuller near t=0.3, then tapers
 * smoothly to a soft sculpted tip at t=1.
 */
export function hairLockProfile(t: number): number {
  const u = Math.max(0, Math.min(1, t));
  if (u >= 1) return 0;
  const swell = Math.sin(Math.pow(u, 0.72) * Math.PI);
  return Math.max(0, swell);
}

/**
 * Builds a closed, smoothly shaded curved hair-lock BufferGeometry along a
 * 3D spline with elliptical cross-section and smooth Nendoroid taper.
 */
export function buildHairLockGeometry(
  spec: HairLockSpec,
  tubularSegments = 16,
  radialSegments = 10
): THREE.BufferGeometry {
  const curve = new THREE.CatmullRomCurve3(
    spec.points.map(([x, y, z]) => new THREE.Vector3(x, y, z))
  );
  const frames = curve.computeFrenetFrames(tubularSegments, false);
  const positions: number[] = [];
  const indices: number[] = [];

  const ringStride = radialSegments + 1;

  for (let i = 0; i <= tubularSegments; i += 1) {
    const t = i / tubularSegments;
    const center = curve.getPointAt(t);
    const scale = i === 0 || i === tubularSegments ? 0 : hairLockProfile(t);
    const normal = frames.normals[i];

    // Orient thickness roughly outward from head center so locks hug the skull cleanly
    const outward = center.clone().normalize();
    const tangent = frames.tangents[i];
    const flatNormal = outward
      .clone()
      .addScaledVector(tangent, -outward.dot(tangent));
    const nVec =
      flatNormal.lengthSq() > 1e-5 ? flatNormal.normalize() : normal;
    const bVec = new THREE.Vector3().crossVectors(tangent, nVec).normalize();

    for (let j = 0; j <= radialSegments; j += 1) {
      const theta = (j / radialSegments) * Math.PI * 2;
      const cos = Math.cos(theta);
      const sin = Math.sin(theta);

      const px =
        center.x +
        (nVec.x * cos * spec.thickness + bVec.x * sin * spec.width) * scale;
      const py =
        center.y +
        (nVec.y * cos * spec.thickness + bVec.y * sin * spec.width) * scale;
      const pz =
        center.z +
        (nVec.z * cos * spec.thickness + bVec.z * sin * spec.width) * scale;
      positions.push(px, py, pz);
    }
  }

  for (let i = 0; i < tubularSegments; i += 1) {
    for (let j = 0; j < radialSegments; j += 1) {
      const a = i * ringStride + j;
      const b = (i + 1) * ringStride + j;
      const c = (i + 1) * ringStride + (j + 1);
      const d = i * ringStride + (j + 1);
      indices.push(a, d, b);
      indices.push(b, d, c);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    "position",
    new THREE.Float32BufferAttribute(positions, 3)
  );
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

/**
 * Broad, overlapping fluffy Pop Mart / Nendoroid hair locks matching Concept E:
 * full forehead coverage with gentle side-parted swept waves, outward fluffy
 * temple flares, soft ear-framing locks, and a delicate top cowlick.
 */
export const NENDOROID_HAIR_LOCKS: readonly HairLockSpec[] = [
  // Broad center-left main sweeping wave (closes forehead gap cleanly)
  {
    points: [
      [0.02, 0.35, 0.04],
      [-0.03, 0.28, 0.25],
      [-0.08, 0.14, 0.34],
      [-0.14, 0.025, 0.34],
    ],
    width: 0.145,
    thickness: 0.064,
  },
  // Broad center-right sweeping bang overlapping cleanly with center-left
  {
    points: [
      [0.04, 0.35, 0.05],
      [0.08, 0.27, 0.26],
      [0.05, 0.14, 0.348],
      [0.01, 0.03, 0.355],
    ],
    width: 0.138,
    thickness: 0.062,
  },
  // Right-side swept bang curving gracefully over right brow
  {
    points: [
      [0.12, 0.33, 0.03],
      [0.2, 0.24, 0.22],
      [0.24, 0.11, 0.295],
      [0.21, 0.01, 0.305],
    ],
    width: 0.132,
    thickness: 0.06,
  },
  // Left-side swept bang curving over left brow
  {
    points: [
      [-0.12, 0.33, 0.03],
      [-0.22, 0.23, 0.21],
      [-0.26, 0.11, 0.28],
      [-0.24, 0.01, 0.29],
    ],
    width: 0.132,
    thickness: 0.06,
  },
  // Left fluffy outward temple flare (Concept E's signature wide anime silhouette)
  {
    points: [
      [-0.18, 0.31, -0.02],
      [-0.33, 0.22, 0.06],
      [-0.43, 0.11, 0.08],
      [-0.47, 0.08, 0.04],
    ],
    width: 0.112,
    thickness: 0.068,
  },
  // Right fluffy outward temple flare
  {
    points: [
      [0.18, 0.31, -0.02],
      [0.33, 0.21, 0.06],
      [0.43, 0.09, 0.06],
      [0.47, 0.04, 0.02],
    ],
    width: 0.112,
    thickness: 0.068,
  },
  // Left lower sideburn framing cheek in front of ear
  {
    points: [
      [-0.26, 0.2, 0.04],
      [-0.35, 0.09, 0.12],
      [-0.36, -0.02, 0.155],
      [-0.32, -0.11, 0.14],
    ],
    width: 0.086,
    thickness: 0.054,
  },
  // Right lower sideburn framing cheek in front of ear
  {
    points: [
      [0.26, 0.2, 0.04],
      [0.35, 0.09, 0.12],
      [0.36, -0.02, 0.155],
      [0.32, -0.11, 0.14],
    ],
    width: 0.086,
    thickness: 0.054,
  },
  // Signature Concept E top cowlick / ahoge tuft #1
  {
    points: [
      [0.06, 0.35, -0.02],
      [0.11, 0.425, -0.02],
      [0.18, 0.455, -0.04],
      [0.22, 0.43, -0.06],
    ],
    width: 0.04,
    thickness: 0.03,
  },
  // Secondary tiny top cowlick tuft #2
  {
    points: [
      [0.1, 0.34, -0.05],
      [0.17, 0.395, -0.06],
      [0.24, 0.395, -0.09],
    ],
    width: 0.032,
    thickness: 0.024,
  },
];
