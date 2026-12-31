import * as THREE from "three";
import {
  TORSO_COLLAR_RADIUS,
  TORSO_COLLAR_TUBE,
  TORSO_COLLAR_Y,
  TORSO_DEPTH_RATIO,
  TORSO_HEM_RADIUS,
  TORSO_HEM_TUBE,
  TORSO_HEM_Y,
  sampleTorsoProfile,
} from "./torsoGeometry";

let sharedTorsoGeometry: THREE.LatheGeometry | null = null;

function getSharedTorsoGeometry(): THREE.LatheGeometry {
  if (!sharedTorsoGeometry) {
    const profile = sampleTorsoProfile().map(
      ([r, y]) => new THREE.Vector2(r, y)
    );
    sharedTorsoGeometry = new THREE.LatheGeometry(profile, 32);
    sharedTorsoGeometry.computeVertexNormals();
  }
  return sharedTorsoGeometry;
}

interface ChibiTorsoProps {
  color: string;
}

/**
 * Clean minimal sculpted vinyl chibi torso with fuller shoulders, a soft white
 * collar ring at the head junction, and a subtle waist/hem trim matching
 * ChibiArm cuffs and ChibiLeg soles.
 */
export function ChibiTorso({ color }: ChibiTorsoProps) {
  const geometry = getSharedTorsoGeometry();

  return (
    <group scale={[1, 1, TORSO_DEPTH_RATIO]}>
      <mesh geometry={geometry} castShadow receiveShadow>
        <meshPhysicalMaterial
          color={color}
          roughness={0.28}
          metalness={0.02}
          clearcoat={0.32}
          clearcoatRoughness={0.28}
        />
      </mesh>

      {/* Soft white crewneck collar tucked into the head-torso junction */}
      <mesh
        position={[0, TORSO_COLLAR_Y, 0]}
        rotation={[Math.PI / 2, 0, 0]}
        castShadow
      >
        <torusGeometry args={[TORSO_COLLAR_RADIUS, TORSO_COLLAR_TUBE, 12, 28]} />
        <meshStandardMaterial color="#f8fafc" roughness={0.55} />
      </mesh>

      {/* Subtle matching hem rim right above the seated hip line */}
      <mesh
        position={[0, TORSO_HEM_Y, 0]}
        rotation={[Math.PI / 2, 0, 0]}
        castShadow
      >
        <torusGeometry args={[TORSO_HEM_RADIUS, TORSO_HEM_TUBE, 10, 28]} />
        <meshStandardMaterial color="#f8fafc" roughness={0.55} />
      </mesh>
    </group>
  );
}
