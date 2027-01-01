import type { ActivityState } from "../types.ts";
import type { IdleActivity } from "./idleActivity.ts";
import type { Vec3 } from "./room.ts";

export type LegSide = "left" | "right";
export type AvatarPosture = "seated" | "standing" | "walking";

export interface LegJoints {
  /** Pitch around +X (negative swings the thigh forward toward +Z). */
  hipX: number;
  /** Splay around +Z (negative splays left leg outward, positive splays right). */
  hipZ: number;
  /** Knee bend around +X (positive folds the shin back/down relative to thigh). */
  kneeX: number;
  /** Foot pitch around +X. */
  ankleX: number;
}

export interface LegsPose {
  left: LegJoints;
  right: LegJoints;
}

export interface LegPoints {
  hip: Vec3;
  knee: Vec3;
  ankle: Vec3;
  sole: Vec3;
}

export interface LegsPoseInput {
  posture: AvatarPosture;
  state: ActivityState;
  idleActivity?: IdleActivity;
  t: number;
  seedOffset: number;
  reducedMotion: boolean;
  stretchAmount?: number;
}

/**
 * Hip pivot sits inside the lower sculpted torso (torso bottom is TORSO_BOTTOM_Y = 0.405).
 * LEG_THIGH_LENGTH + LEG_SHIN_LENGTH + LEG_FOOT_HEIGHT === LEG_HIP_Y so a
 * straight standing leg plants the sole directly on y=0.
 */
export const LEG_HIP_X = 0.112;
export const LEG_HIP_Y = 0.45;
export const LEG_HIP_Z = 0.045;
export const LEG_THIGH_LENGTH = 0.195;
export const LEG_SHIN_LENGTH = 0.18;
export const LEG_FOOT_HEIGHT = 0.075;

function rotateX([x, y, z]: Vec3, angle: number): Vec3 {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return [x, y * c - z * s, y * s + z * c];
}

function rotateZ([x, y, z]: Vec3, angle: number): Vec3 {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return [x * c - y * s, x * s + y * c, z];
}

function addVec3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

/** Forward kinematics matching Three.js XYZ Euler hierarchy of ChibiLeg. */
export function computeLegPoints(joints: LegJoints, side: LegSide): LegPoints {
  const sign = side === "left" ? -1 : 1;
  const hip: Vec3 = [sign * LEG_HIP_X, LEG_HIP_Y, LEG_HIP_Z];

  const thighLocal: Vec3 = [0, -LEG_THIGH_LENGTH, 0];
  const shinInHip = rotateX([0, -LEG_SHIN_LENGTH, 0], joints.kneeX);
  const footInHip = rotateX([0, -LEG_FOOT_HEIGHT, 0], joints.kneeX + joints.ankleX);

  const toWorld = (v: Vec3): Vec3 => rotateX(rotateZ(v, joints.hipZ), joints.hipX);

  const knee = addVec3(hip, toWorld(thighLocal));
  const ankle = addVec3(knee, toWorld(shinInHip));
  const sole = addVec3(ankle, toWorld(footInHip));

  return { hip, knee, ankle, sole };
}

function seatedBase(side: LegSide): LegJoints {
  const sign = side === "left" ? -1 : 1;
  return {
    hipX: -1.52,
    hipZ: sign * 0.06,
    kneeX: 1.38,
    ankleX: 0.14,
  };
}

function standingBase(side: LegSide): LegJoints {
  const sign = side === "left" ? -1 : 1;
  return {
    hipX: 0,
    hipZ: sign * 0.03,
    kneeX: 0,
    ankleX: 0,
  };
}

function seatedLegPose(
  state: ActivityState,
  idleActivity: IdleActivity | undefined,
  t: number,
  seedOffset: number,
  stretchAmount: number
): LegsPose {
  const left = seatedBase("left");
  const right = seatedBase("right");

  switch (state) {
    case "coding":
    case "terminal": {
      const speed = state === "coding" ? 7.0 : 4.8;
      const tap = Math.sin(t * speed + seedOffset);
      left.kneeX += tap * 0.055;
      left.ankleX -= tap * 0.08;
      right.kneeX -= tap * 0.055;
      right.ankleX += tap * 0.08;
      return { left, right };
    }
    case "reading":
    case "browsing": {
      const sway = Math.sin(t * 1.4 + seedOffset);
      left.kneeX += sway * 0.035;
      right.kneeX -= sway * 0.035;
      return { left, right };
    }
    case "thinking": {
      const bob = Math.sin(t * 2.0 + seedOffset);
      right.kneeX -= 0.06 + bob * 0.04;
      right.ankleX += bob * 0.06;
      return { left, right };
    }
    case "waiting_approval": {
      const kick = Math.sin(t * 9.0 + seedOffset);
      left.hipX -= kick * 0.08;
      left.kneeX -= kick * 0.22;
      left.ankleX += kick * 0.1;
      right.hipX += kick * 0.08;
      right.kneeX += kick * 0.22;
      right.ankleX -= kick * 0.1;
      return { left, right };
    }
    case "error": {
      const jitter = Math.sin(t * 9.0 + seedOffset) * 0.035;
      left.kneeX += 0.12 + jitter;
      right.kneeX += 0.12 - jitter;
      return { left, right };
    }
    case "idle":
      return seatedIdleLegPose(left, right, idleActivity, t, seedOffset, stretchAmount);
    default:
      return { left, right };
  }
}

function seatedIdleLegPose(
  left: LegJoints,
  right: LegJoints,
  idleActivity: IdleActivity | undefined,
  t: number,
  seedOffset: number,
  stretchAmount: number
): LegsPose {
  switch (idleActivity) {
    case "sleeping": {
      left.hipX = -1.5;
      right.hipX = -1.5;
      left.hipZ = -0.09;
      right.hipZ = 0.09;
      left.kneeX = 1.32;
      right.kneeX = 1.32;
      left.ankleX = 0.22;
      right.ankleX = 0.22;
      return { left, right };
    }
    case "music": {
      const beat = Math.sin(t * 6.2 + seedOffset);
      left.kneeX += beat * 0.12;
      left.ankleX -= beat * 0.1;
      right.kneeX -= beat * 0.12;
      right.ankleX += beat * 0.1;
      return { left, right };
    }
    case "stretch": {
      const extend = Math.max(0, Math.min(1, stretchAmount));
      left.kneeX -= extend * 0.36;
      right.kneeX -= extend * 0.36;
      left.ankleX += extend * 0.18;
      right.ankleX += extend * 0.18;
      return { left, right };
    }
    default: {
      const sway = Math.sin(t * 1.6 + seedOffset);
      left.kneeX += sway * 0.045;
      right.kneeX -= sway * 0.045;
      return { left, right };
    }
  }
}

function standingLegPose(
  idleActivity: IdleActivity | undefined,
  t: number,
  seedOffset: number,
  stretchAmount: number
): LegsPose {
  const left = standingBase("left");
  const right = standingBase("right");

  if (idleActivity === "music") {
    const bounce = Math.abs(Math.sin(t * 3.1 + seedOffset));
    const flex = bounce * 0.14;
    left.hipX = -flex * 0.5;
    right.hipX = -flex * 0.5;
    left.kneeX = flex;
    right.kneeX = flex;
    left.ankleX = -flex * 0.5;
    right.ankleX = -flex * 0.5;
    return { left, right };
  }

  if (idleActivity === "stretch") {
    const rise = Math.max(0, Math.min(1, stretchAmount));
    left.ankleX = rise * 0.16;
    right.ankleX = rise * 0.16;
    return { left, right };
  }

  const shift = Math.sin(t * 1.2 + seedOffset) * 0.02;
  left.kneeX = Math.max(0, shift);
  right.kneeX = Math.max(0, -shift);
  return { left, right };
}

function walkingLegPose(t: number): LegsPose {
  // Contralateral to arms in AgentAvatar (arms use sin(t * 10) * 0.55).
  const phase = t * 10;
  const stride = Math.sin(phase);
  const swing = Math.cos(phase);

  const left: LegJoints = {
    hipX: -stride * 0.52,
    hipZ: -0.03,
    kneeX: 0.06 + Math.max(0, -swing) * 0.52,
    ankleX: stride * 0.12,
  };
  const right: LegJoints = {
    hipX: stride * 0.52,
    hipZ: 0.03,
    kneeX: 0.06 + Math.max(0, swing) * 0.52,
    ankleX: -stride * 0.12,
  };
  return { left, right };
}

export function computeLegsPose(input: LegsPoseInput): LegsPose {
  if (input.reducedMotion) {
    if (input.posture === "seated") {
      return { left: seatedBase("left"), right: seatedBase("right") };
    }
    return { left: standingBase("left"), right: standingBase("right") };
  }

  if (input.posture === "walking") {
    return walkingLegPose(input.t);
  }
  if (input.posture === "standing") {
    return standingLegPose(
      input.idleActivity,
      input.t,
      input.seedOffset,
      input.stretchAmount ?? 0
    );
  }
  return seatedLegPose(
    input.state,
    input.idleActivity,
    input.t,
    input.seedOffset,
    input.stretchAmount ?? 0
  );
}
