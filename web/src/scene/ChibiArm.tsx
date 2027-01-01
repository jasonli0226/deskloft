import type { ReactNode, RefObject } from "react";
import * as THREE from "three";
import {
  SKIN_COLOR,
  SKIN_MATERIAL,
  SWEATER_MATERIAL,
} from "./avatarMaterial";
import {
  ARM_FOREARM_LENGTH,
  ARM_SHOULDER_X,
  ARM_SHOULDER_Y,
  ARM_SHOULDER_Z,
  ARM_UPPER_LENGTH,
  type ArmJoints,
  type ArmSide,
} from "./armPose";

export interface ChibiArmRefs {
  shoulder: RefObject<THREE.Group | null>;
  elbow: RefObject<THREE.Group | null>;
  wrist: RefObject<THREE.Group | null>;
}

interface ChibiArmProps {
  side: ArmSide;
  color: string;
  refs: ChibiArmRefs;
  children?: ReactNode;
}

export function applyArmJoints(
  refs: ChibiArmRefs,
  target: ArmJoints,
  blend: number
): void {
  const shoulder = refs.shoulder.current;
  const elbow = refs.elbow.current;
  const wrist = refs.wrist.current;
  if (!shoulder || !elbow || !wrist) return;

  shoulder.rotation.x = THREE.MathUtils.lerp(
    shoulder.rotation.x,
    target.shoulderX,
    blend
  );
  shoulder.rotation.z = THREE.MathUtils.lerp(
    shoulder.rotation.z,
    target.shoulderZ,
    blend
  );
  elbow.rotation.x = THREE.MathUtils.lerp(elbow.rotation.x, target.elbowX, blend);
  elbow.rotation.z = THREE.MathUtils.lerp(elbow.rotation.z, target.elbowZ, blend);
  wrist.rotation.x = THREE.MathUtils.lerp(wrist.rotation.x, target.wristX, blend);
}

/** Agent-colored sweater sleeves with cuffed wrist and warm skin-toned chibi mitten hand. */
export function ChibiArm({ side, color, refs, children }: ChibiArmProps) {
  const sign = side === "left" ? -1 : 1;

  return (
    <group
      ref={refs.shoulder}
      position={[sign * ARM_SHOULDER_X, ARM_SHOULDER_Y, ARM_SHOULDER_Z]}
    >
      {/* Upper sweater sleeve */}
      <mesh position={[0, -ARM_UPPER_LENGTH / 2, 0]} castShadow>
        <capsuleGeometry args={[0.064, Math.max(0.01, ARM_UPPER_LENGTH - 0.02), 10, 16]} />
        <meshPhysicalMaterial color={color} {...SWEATER_MATERIAL} />
      </mesh>

      <group ref={refs.elbow} position={[0, -ARM_UPPER_LENGTH, 0]}>
        {/* Lower sweater sleeve */}
        <mesh position={[0, -ARM_FOREARM_LENGTH / 2, 0]} castShadow>
          <capsuleGeometry args={[0.058, Math.max(0.01, ARM_FOREARM_LENGTH - 0.02), 10, 16]} />
          <meshPhysicalMaterial color={color} {...SWEATER_MATERIAL} />
        </mesh>

        {/* Rounded ribbed sweater cuff at wrist */}
        <mesh
          position={[0, -ARM_FOREARM_LENGTH + 0.014, 0]}
          rotation={[Math.PI / 2, 0, 0]}
          castShadow
        >
          <torusGeometry args={[0.053, 0.014, 10, 20]} />
          <meshPhysicalMaterial color={color} {...SWEATER_MATERIAL} />
        </mesh>

        <group ref={refs.wrist} position={[0, -ARM_FOREARM_LENGTH, 0]}>
          {/* Cute warm skin chibi palm/mitten */}
          <mesh
            position={[0, -0.04, 0.005]}
            scale={[0.96, 1.06, 0.82]}
            castShadow
          >
            <sphereGeometry args={[0.056, 18, 14]} />
            <meshPhysicalMaterial color={SKIN_COLOR} {...SKIN_MATERIAL} />
          </mesh>

          {/* Stubby skin thumb */}
          <mesh
            position={[-sign * 0.044, -0.022, 0.016]}
            rotation={[0.2, 0, -sign * 0.65]}
            castShadow
          >
            <capsuleGeometry args={[0.019, 0.026, 8, 12]} />
            <meshPhysicalMaterial color={SKIN_COLOR} {...SKIN_MATERIAL} />
          </mesh>

          {children}
        </group>
      </group>
    </group>
  );
}
