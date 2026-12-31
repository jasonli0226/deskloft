import type { RefObject } from "react";
import * as THREE from "three";
import {
  LEG_FOOT_HEIGHT,
  LEG_HIP_X,
  LEG_HIP_Y,
  LEG_HIP_Z,
  LEG_SHIN_LENGTH,
  LEG_THIGH_LENGTH,
  type LegJoints,
  type LegSide,
} from "./legPose";

export interface ChibiLegRefs {
  hip: RefObject<THREE.Group | null>;
  knee: RefObject<THREE.Group | null>;
  ankle: RefObject<THREE.Group | null>;
}

interface ChibiLegProps {
  side: LegSide;
  color: string;
  refs: ChibiLegRefs;
}

export function applyLegJoints(
  refs: ChibiLegRefs,
  target: LegJoints,
  blend: number
): void {
  const hip = refs.hip.current;
  const knee = refs.knee.current;
  const ankle = refs.ankle.current;
  if (!hip || !knee || !ankle) return;

  hip.rotation.x = THREE.MathUtils.lerp(hip.rotation.x, target.hipX, blend);
  hip.rotation.z = THREE.MathUtils.lerp(hip.rotation.z, target.hipZ, blend);
  knee.rotation.x = THREE.MathUtils.lerp(knee.rotation.x, target.kneeX, blend);
  ankle.rotation.x = THREE.MathUtils.lerp(ankle.rotation.x, target.ankleX, blend);
}

/** Articulated glossy vinyl chibi leg matching ChibiArm proportions and finish. */
export function ChibiLeg({ side, color, refs }: ChibiLegProps) {
  const sign = side === "left" ? -1 : 1;

  return (
    <group ref={refs.hip} position={[sign * LEG_HIP_X, LEG_HIP_Y, LEG_HIP_Z]}>
      <mesh castShadow>
        <sphereGeometry args={[0.062, 16, 14]} />
        <meshPhysicalMaterial
          color={color}
          roughness={0.28}
          metalness={0.02}
          clearcoat={0.32}
          clearcoatRoughness={0.28}
        />
      </mesh>

      <mesh position={[0, -LEG_THIGH_LENGTH / 2, 0]} castShadow>
        <cylinderGeometry args={[0.061, 0.052, LEG_THIGH_LENGTH, 16]} />
        <meshPhysicalMaterial
          color={color}
          roughness={0.28}
          metalness={0.02}
          clearcoat={0.32}
          clearcoatRoughness={0.28}
        />
      </mesh>

      <group ref={refs.knee} position={[0, -LEG_THIGH_LENGTH, 0]}>
        <mesh castShadow>
          <sphereGeometry args={[0.052, 16, 14]} />
          <meshPhysicalMaterial
            color={color}
            roughness={0.28}
            metalness={0.02}
            clearcoat={0.32}
            clearcoatRoughness={0.28}
          />
        </mesh>

        <mesh position={[0, -LEG_SHIN_LENGTH / 2, 0]} castShadow>
          <cylinderGeometry args={[0.051, 0.045, LEG_SHIN_LENGTH, 16]} />
          <meshPhysicalMaterial
            color={color}
            roughness={0.28}
            metalness={0.02}
            clearcoat={0.32}
            clearcoatRoughness={0.28}
          />
        </mesh>

        <group ref={refs.ankle} position={[0, -LEG_SHIN_LENGTH, 0]}>
          <mesh
            position={[0, -0.022, 0.036]}
            scale={[1.02, 0.78, 1.46]}
            castShadow
          >
            <sphereGeometry args={[0.056, 18, 14]} />
            <meshPhysicalMaterial
              color={color}
              roughness={0.26}
              metalness={0.02}
              clearcoat={0.34}
              clearcoatRoughness={0.26}
            />
          </mesh>

          <mesh
            position={[0, -LEG_FOOT_HEIGHT + 0.011, 0.036]}
            scale={[0.96, 0.2, 1.4]}
            castShadow
          >
            <sphereGeometry args={[0.056, 16, 10]} />
            <meshStandardMaterial color="#f8fafc" roughness={0.55} />
          </mesh>
        </group>
      </group>
    </group>
  );
}
