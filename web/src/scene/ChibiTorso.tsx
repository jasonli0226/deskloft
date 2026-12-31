import * as THREE from "three";
import { TORSO_DEPTH_RATIO, sampleTorsoProfile } from "./torsoGeometry";

let sharedTorsoGeometry: THREE.LatheGeometry | null = null;

function getSharedTorsoGeometry(): THREE.LatheGeometry {
  if (!sharedTorsoGeometry) {
    const profile = sampleTorsoProfile().map(
      ([r, y]) => new THREE.Vector2(r, y)
    );
    // Keep LatheGeometry's analytic constructor normals so the phi=0/2pi seam shades smoothly.
    sharedTorsoGeometry = new THREE.LatheGeometry(profile, 32);
  }
  return sharedTorsoGeometry;
}

interface ChibiTorsoProps {
  color: string;
}

/** Clean minimal monochrome sculpted vinyl chibi torso matching ChibiArm and ChibiLeg. */
export function ChibiTorso({ color }: ChibiTorsoProps) {
  const geometry = getSharedTorsoGeometry();

  return (
    <mesh
      geometry={geometry}
      scale={[1, 1, TORSO_DEPTH_RATIO]}
      castShadow
      receiveShadow
    >
      <meshPhysicalMaterial
        color={color}
        roughness={0.28}
        metalness={0.02}
        clearcoat={0.32}
        clearcoatRoughness={0.28}
      />
    </mesh>
  );
}
