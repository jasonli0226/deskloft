import type { RefObject } from "react";
import * as THREE from "three";
import {
  PANTS_COLOR,
  PANTS_MATERIAL,
  SHOE_COLOR,
  SHOE_MATERIAL,
  SHOE_SOLE_COLOR,
} from "./avatarMaterial";
import {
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

/** Dark slate trousers leg with rolled ankle cuff and chunky Pop Mart / Nendoroid vinyl shoe. */
export function ChibiLeg({ side, refs }: ChibiLegProps) {
  const sign = side === "left" ? -1 : 1;

  return (
    <group ref={refs.hip} position={[sign * LEG_HIP_X, LEG_HIP_Y, LEG_HIP_Z]}>
      {/* Trousers thigh */}
      <mesh position={[0, -LEG_THIGH_LENGTH / 2, 0]} castShadow>
        <capsuleGeometry args={[0.072, Math.max(0.01, LEG_THIGH_LENGTH - 0.02), 10, 16]} />
        <meshPhysicalMaterial color={PANTS_COLOR} {...PANTS_MATERIAL} />
      </mesh>

      <group ref={refs.knee} position={[0, -LEG_THIGH_LENGTH, 0]}>
        {/* Trousers shin */}
        <mesh position={[0, -LEG_SHIN_LENGTH / 2, 0]} castShadow>
          <capsuleGeometry args={[0.063, Math.max(0.01, LEG_SHIN_LENGTH - 0.02), 10, 16]} />
          <meshPhysicalMaterial color={PANTS_COLOR} {...PANTS_MATERIAL} />
        </mesh>

        {/* Subtle rolled trouser cuff above the shoe */}
        <mesh
          position={[0, -LEG_SHIN_LENGTH + 0.026, 0]}
          rotation={[Math.PI / 2, 0, 0]}
          castShadow
        >
          <torusGeometry args={[0.061, 0.015, 10, 20]} />
          <meshPhysicalMaterial color={PANTS_COLOR} {...PANTS_MATERIAL} />
        </mesh>

        <group ref={refs.ankle} position={[0, -LEG_SHIN_LENGTH, 0]}>
          {/* Chunky rounded vinyl shoe upper */}
          <mesh
            position={[0, -0.02, 0.036]}
            scale={[1.14, 0.78, 1.44]}
            castShadow
          >
            <sphereGeometry args={[0.069, 18, 14]} />
            <meshPhysicalMaterial color={SHOE_COLOR} {...SHOE_MATERIAL} />
          </mesh>

          {/* Flat chunky shoe sole rim grounding at y = -0.075 (-LEG_FOOT_HEIGHT) */}
          <mesh
            position={[0, -0.059, 0.036]}
            scale={[1.12, 1, 1.4]}
            castShadow
          >
            <cylinderGeometry args={[0.066, 0.069, 0.032, 18]} />
            <meshPhysicalMaterial color={SHOE_SOLE_COLOR} {...SHOE_MATERIAL} />
          </mesh>
        </group>
      </group>
    </group>
  );
}
