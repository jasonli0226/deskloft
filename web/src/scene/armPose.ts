import type { ActivityState } from "../types.ts";
import type { IdleActivity } from "./idleActivity.ts";
import type { Vec3 } from "./room.ts";

export type ArmSide = "left" | "right";

export interface ArmJoints {
  /** Pitch around +X (negative swings the upper arm forward toward +Z). */
  shoulderX: number;
  /** Splay around +Z (negative splays left arm outward, positive splays right). */
  shoulderZ: number;
  /** Elbow bend around +X (negative bends the forearm forward/upward). */
  elbowX: number;
  /** Forearm yaw/angle around +Z (inward toward chest/keyboard). */
  elbowZ: number;
  /** Hand pitch around +X. */
  wristX: number;
}

export interface ArmsPose {
  left: ArmJoints;
  right: ArmJoints;
}

export interface ArmPoints {
  shoulder: Vec3;
  elbow: Vec3;
  wrist: Vec3;
  tip: Vec3;
}

export interface ArmsPoseInput {
  walking: boolean;
  state: ActivityState;
  idleActivity?: IdleActivity;
  t: number;
  seedOffset: number;
  reducedMotion: boolean;
  sipAmount?: number;
  stretchAmount?: number;
  phoneTap?: number;
}

export const ARM_SHOULDER_X = 0.198;
export const ARM_SHOULDER_Y = 0.755;
export const ARM_SHOULDER_Z = 0.03;
export const ARM_UPPER_LENGTH = 0.155;
export const ARM_FOREARM_LENGTH = 0.148;
export const ARM_HAND_LENGTH = 0.088;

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

/** Forward kinematics matching Three.js XYZ Euler hierarchy of ChibiArm. */
export function computeArmPoints(joints: ArmJoints, side: ArmSide): ArmPoints {
  const sign = side === "left" ? -1 : 1;
  const shoulder: Vec3 = [sign * ARM_SHOULDER_X, ARM_SHOULDER_Y, ARM_SHOULDER_Z];

  const toWorld = (v: Vec3): Vec3 =>
    rotateX(rotateZ(v, joints.shoulderZ), joints.shoulderX);
  const toShoulder = (v: Vec3): Vec3 =>
    rotateX(rotateZ(v, joints.elbowZ), joints.elbowX);

  const elbow = addVec3(shoulder, toWorld([0, -ARM_UPPER_LENGTH, 0]));
  const forearmVec = toWorld(toShoulder([0, -ARM_FOREARM_LENGTH, 0]));
  const wrist = addVec3(elbow, forearmVec);
  const handVec = toWorld(toShoulder(rotateX([0, -ARM_HAND_LENGTH, 0], joints.wristX)));
  const tip = addVec3(wrist, handVec);

  return { shoulder, elbow, wrist, tip };
}

function relaxedArm(side: ArmSide): ArmJoints {
  const sign = side === "left" ? -1 : 1;
  return {
    shoulderX: -0.35,
    shoulderZ: sign * 0.16,
    elbowX: -0.45,
    elbowZ: -sign * 0.12,
    wristX: 0.08,
  };
}

function typingArm(side: ArmSide, offset: number): ArmJoints {
  const sign = side === "left" ? -1 : 1;
  return {
    shoulderX: -1.02,
    shoulderZ: sign * 0.14,
    elbowX: -1.02 + offset * 0.1,
    elbowZ: -sign * 0.24,
    wristX: 0.2 + offset * 0.11,
  };
}

function walkingArmPose(t: number): ArmsPose {
  // Contralateral to legs in legPose (legs use -sin(t * 10) for left hip).
  const stride = Math.sin(t * 10);
  const leftShoulder = stride * 0.52;
  const rightShoulder = -stride * 0.52;

  return {
    left: {
      shoulderX: leftShoulder,
      shoulderZ: -0.14,
      elbowX: -0.34 - Math.max(0, -leftShoulder) * 0.36,
      elbowZ: 0.08,
      wristX: 0.05,
    },
    right: {
      shoulderX: rightShoulder,
      shoulderZ: 0.14,
      elbowX: -0.34 - Math.max(0, -rightShoulder) * 0.36,
      elbowZ: -0.08,
      wristX: 0.05,
    },
  };
}

function idleArmPose(
  activity: IdleActivity | undefined,
  t: number,
  seedOffset: number,
  sipAmount: number,
  stretchAmount: number,
  phoneTap: number
): ArmsPose {
  switch (activity) {
    case "sleeping":
      return {
        left: {
          shoulderX: -0.22,
          shoulderZ: -0.2,
          elbowX: -0.46,
          elbowZ: 0.16,
          wristX: 0.12,
        },
        right: {
          shoulderX: -0.22,
          shoulderZ: 0.2,
          elbowX: -0.46,
          elbowZ: -0.16,
          wristX: 0.12,
        },
      };

    case "phone": {
      const sway = Math.sin(t * 1.8 + seedOffset) * 0.025;
      return {
        left: {
          shoulderX: -0.68 + sway,
          shoulderZ: -0.06,
          elbowX: -1.04,
          elbowZ: 0.38,
          wristX: 0.12,
        },
        right: {
          shoulderX: -0.68 - phoneTap * 0.05,
          shoulderZ: 0.06,
          elbowX: -1.04 - phoneTap * 0.12,
          elbowZ: -0.38,
          wristX: 0.12 + phoneTap * 0.1,
        },
      };
    }

    case "coffee": {
      const sip = Math.max(0, Math.min(1, sipAmount));
      return {
        left: {
          shoulderX: -0.3,
          shoulderZ: -0.2,
          elbowX: -0.48,
          elbowZ: 0.14,
          wristX: 0.1,
        },
        right: {
          shoulderX: -0.42 - sip * 0.38,
          shoulderZ: 0.06 - sip * 0.08,
          elbowX: -1.16 - sip * 0.68,
          elbowZ: -0.26 - sip * 0.14,
          wristX: sip * 0.38,
        },
      };
    }

    case "music": {
      const beat = Math.sin(t * 6.2 + seedOffset);
      return {
        left: {
          shoulderX: -0.36 + beat * 0.14,
          shoulderZ: -0.2,
          elbowX: -0.82 + beat * 0.18,
          elbowZ: 0.16,
          wristX: beat * 0.14,
        },
        right: {
          shoulderX: -0.36 - beat * 0.14,
          shoulderZ: 0.2,
          elbowX: -0.82 - beat * 0.18,
          elbowZ: -0.16,
          wristX: -beat * 0.14,
        },
      };
    }

    case "stretch": {
      const s = Math.max(0, Math.min(1, stretchAmount));
      const wiggle = s * Math.sin(t * 5.2 + seedOffset) * 0.06;
      return {
        left: {
          shoulderX: -0.34 - s * 2.24,
          shoulderZ: -0.2 - s * 0.26 + wiggle,
          elbowX: -0.45 + s * 0.2,
          elbowZ: 0.14 * (1 - s),
          wristX: -s * 0.12,
        },
        right: {
          shoulderX: -0.34 - s * 2.24,
          shoulderZ: 0.2 + s * 0.26 + wiggle,
          elbowX: -0.45 + s * 0.2,
          elbowZ: -0.14 * (1 - s),
          wristX: -s * 0.12,
        },
      };
    }

    default:
      return { left: relaxedArm("left"), right: relaxedArm("right") };
  }
}

export function computeArmsPose(input: ArmsPoseInput): ArmsPose {
  const t = input.reducedMotion ? 0 : input.t;
  const sipAmount = input.reducedMotion ? 0 : (input.sipAmount ?? 0);
  const stretchAmount = input.reducedMotion ? 0 : (input.stretchAmount ?? 0);
  const phoneTap = input.reducedMotion ? 0 : (input.phoneTap ?? 0);

  if (input.walking) {
    if (input.reducedMotion) {
      return { left: relaxedArm("left"), right: relaxedArm("right") };
    }
    return walkingArmPose(t);
  }

  switch (input.state) {
    case "coding":
    case "terminal": {
      const speed = input.state === "coding" ? 14 : 9.5;
      const leftPulse = input.reducedMotion ? 0 : Math.sin(t * speed + input.seedOffset);
      const rightPulse = input.reducedMotion ? 0 : Math.cos(t * speed + input.seedOffset);
      return {
        left: typingArm("left", leftPulse),
        right: typingArm("right", rightPulse),
      };
    }

    case "reading":
    case "browsing": {
      const mouseSway = input.reducedMotion ? 0 : Math.sin(t * 2.6 + input.seedOffset);
      return {
        left: {
          shoulderX: -0.96,
          shoulderZ: -0.14,
          elbowX: -1.04,
          elbowZ: 0.26,
          wristX: 0.18,
        },
        right: {
          shoulderX: -1.02,
          shoulderZ: 0.16 + mouseSway * 0.08,
          elbowX: -1.0,
          elbowZ: -0.06 + mouseSway * 0.05,
          wristX: 0.2,
        },
      };
    }

    case "thinking": {
      const nod = input.reducedMotion ? 0 : Math.sin(t * 2.0 + input.seedOffset);
      return {
        left: {
          shoulderX: -0.82,
          shoulderZ: -0.14,
          elbowX: -1.04,
          elbowZ: 0.3,
          wristX: 0.22,
        },
        right: {
          shoulderX: -0.92,
          shoulderZ: -0.06,
          elbowX: -1.56 + nod * 0.05,
          elbowZ: -0.44,
          wristX: -0.12,
        },
      };
    }

    case "waiting_approval": {
      const wave = input.reducedMotion ? 0 : Math.sin(t * 9 + input.seedOffset);
      return {
        left: {
          shoulderX: -2.55,
          shoulderZ: -0.34 + wave * 0.24,
          elbowX: -0.32 + wave * 0.22,
          elbowZ: 0.1,
          wristX: wave * 0.18,
        },
        right: {
          shoulderX: -2.55,
          shoulderZ: 0.34 - wave * 0.24,
          elbowX: -0.32 - wave * 0.22,
          elbowZ: -0.1,
          wristX: -wave * 0.18,
        },
      };
    }

    case "error": {
      const tremble = input.reducedMotion ? 0 : Math.sin(t * 9 + input.seedOffset) * 0.05;
      return {
        left: {
          shoulderX: -2.02,
          shoulderZ: -0.22 + tremble,
          elbowX: -0.96,
          elbowZ: 0.44,
          wristX: -0.1,
        },
        right: {
          shoulderX: -2.02,
          shoulderZ: 0.22 - tremble,
          elbowX: -0.96,
          elbowZ: -0.44,
          wristX: -0.1,
        },
      };
    }

    case "idle":
      return idleArmPose(
        input.idleActivity,
        t,
        input.seedOffset,
        sipAmount,
        stretchAmount,
        phoneTap
      );

    default:
      return { left: relaxedArm("left"), right: relaxedArm("right") };
  }
}
