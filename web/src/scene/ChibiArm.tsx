import type { ReactNode, RefObject } from "react";
import * as THREE from "three";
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

/** Articulated glossy vinyl chibi arm with elbow bend and sculpted mitten hand. */
export function ChibiArm({ side, color, refs, children }: ChibiArmProps) {
  const sign = side === "left" ? -1 : 1;

  return (
    <group
      ref={refs.shoulder}
      position={[sign * ARM_SHOULDER_X, ARM_SHOULDER_Y, ARM_SHOULDER_Z]}
    >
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

      <mesh position={[0, -ARM_UPPER_LENGTH / 2, 0]} castShadow>
        <cylinderGeometry args={[0.056, 0.049, ARM_UPPER_LENGTH, 16]} />
        <meshPhysicalMaterial
          color={color}
          roughness={0.28}
          metalness={0.02}
          clearcoat={0.32}
          clearcoatRoughness={0.28}
        />
      </mesh>

      <group ref={refs.elbow} position={[0, -ARM_UPPER_LENGTH, 0]}>
        <mesh castShadow>
          <sphereGeometry args={[0.049, 16, 14]} />
          <meshPhysicalMaterial
            color={color}
            roughness={0.28}
            metalness={0.02}
            clearcoat={0.32}
            clearcoatRoughness={0.28}
          />
        </mesh>

        <mesh position={[0, -ARM_FOREARM_LENGTH / 2, 0]} castShadow>
          <cylinderGeometry args={[0.048, 0.042, ARM_FOREARM_LENGTH, 16]} />
          <meshPhysicalMaterial
            color={color}
            roughness={0.28}
            metalness={0.02}
            clearcoat={0.32}
            clearcoatRoughness={0.28}
          />
        </mesh>

        <group ref={refs.wrist} position={[0, -ARM_FOREARM_LENGTH, 0]}>
          <mesh castShadow>
            <sphereGeometry args={[0.042, 14, 12]} />
            <meshPhysicalMaterial
              color={color}
              roughness={0.28}
              metalness={0.02}
              clearcoat={0.32}
              clearcoatRoughness={0.28}
            />
          </mesh>

          <mesh
            position={[0, -0.046, 0.006]}
            scale={[0.96, 1.16, 0.72]}
            castShadow
          >
            <sphereGeometry args={[0.055, 18, 14]} />
            <meshPhysicalMaterial
              color={color}
              roughness={0.26}
              metalness={0.02}
              clearcoat={0.34}
              clearcoatRoughness={0.26}
            />
          </mesh>

          <mesh
            position={[-sign * 0.045, -0.025, 0.018]}
            rotation={[0.2, 0, -sign * 0.65]}
            castShadow
          >
            <capsuleGeometry args={[0.019, 0.034, 8, 12]} />
            <meshPhysicalMaterial
              color={color}
              roughness={0.26}
              metalness={0.02}
              clearcoat={0.34}
              clearcoatRoughness={0.26}
            />
          </mesh>

          {children}
        </group>
      </group>
    </group>
  );
}
