import * as THREE from "three";
import {
  COLLAR_COLOR,
  PANTS_COLOR,
  PANTS_MATERIAL,
  SWEATER_MATERIAL,
} from "./avatarMaterial";
import {
  TORSO_DEPTH_RATIO,
  sampleTorsoProfile,
  torsoRadiusAtY,
} from "./torsoGeometry";

let sharedSweaterGeometry: THREE.LatheGeometry | null = null;
let sharedPelvisGeometry: THREE.LatheGeometry | null = null;

const WAIST_SPLIT_Y = 0.51;

function getSharedSweaterGeometry(): THREE.LatheGeometry {
  if (!sharedSweaterGeometry) {
    const profile = sampleTorsoProfile()
      .filter(([, y]) => y >= WAIST_SPLIT_Y)
      .map(([r, y]) => new THREE.Vector2(r, y));
    profile.unshift(new THREE.Vector2(0, WAIST_SPLIT_Y));
    profile.splice(1, 0, new THREE.Vector2(torsoRadiusAtY(WAIST_SPLIT_Y), WAIST_SPLIT_Y));
    // Keep LatheGeometry's analytic constructor normals so the phi=0/2pi seam shades smoothly.
    sharedSweaterGeometry = new THREE.LatheGeometry(profile, 32);
  }
  return sharedSweaterGeometry;
}

function getSharedPelvisGeometry(): THREE.LatheGeometry {
  if (!sharedPelvisGeometry) {
    const profile = sampleTorsoProfile()
      .filter(([, y]) => y <= WAIST_SPLIT_Y)
      .map(([r, y]) => new THREE.Vector2(r, y));
    const waistR = torsoRadiusAtY(WAIST_SPLIT_Y);
    profile.push(new THREE.Vector2(waistR * 0.96, WAIST_SPLIT_Y + 0.015));
    profile.push(new THREE.Vector2(0, WAIST_SPLIT_Y + 0.015));
    sharedPelvisGeometry = new THREE.LatheGeometry(profile, 32);
  }
  return sharedPelvisGeometry;
}

interface ChibiTorsoProps {
  color: string;
}

/** Pop Mart / Nendoroid-style crewneck sweater torso with white inner collar and slate trousers pelvis. */
export function ChibiTorso({ color }: ChibiTorsoProps) {
  const sweaterGeometry = getSharedSweaterGeometry();
  const pelvisGeometry = getSharedPelvisGeometry();
  const hemR = torsoRadiusAtY(WAIST_SPLIT_Y);

  return (
    <group>
      {/* Agent-colored crewneck sweater body */}
      <mesh
        geometry={sweaterGeometry}
        scale={[1, 1, TORSO_DEPTH_RATIO]}
        castShadow
        receiveShadow
      >
        <meshPhysicalMaterial color={color} {...SWEATER_MATERIAL} />
      </mesh>

      {/* Subtle rounded sweater hem band at waist */}
      <mesh
        position={[0, WAIST_SPLIT_Y + 0.008, 0]}
        rotation={[Math.PI / 2, 0, 0]}
        scale={[1, TORSO_DEPTH_RATIO, 1]}
        castShadow
      >
        <torusGeometry args={[hemR - 0.004, 0.015, 12, 32]} />
        <meshPhysicalMaterial color={color} {...SWEATER_MATERIAL} />
      </mesh>

      {/* Crewneck sweater collar rim */}
      <mesh
        position={[0, 0.848, 0.005]}
        rotation={[Math.PI / 2 + 0.08, 0, 0]}
        scale={[1, 0.9, 1]}
      >
        <torusGeometry args={[0.106, 0.018, 12, 24]} />
        <meshPhysicalMaterial color={color} {...SWEATER_MATERIAL} />
      </mesh>

      {/* Crisp white inner undershirt collar peek */}
      <mesh
        position={[0, 0.862, 0.005]}
        rotation={[Math.PI / 2 + 0.08, 0, 0]}
        scale={[1, 0.9, 1]}
      >
        <torusGeometry args={[0.09, 0.014, 10, 24]} />
        <meshPhysicalMaterial color={COLLAR_COLOR} {...SWEATER_MATERIAL} />
      </mesh>

      {/* Dark slate trousers pelvis */}
      <mesh
        geometry={pelvisGeometry}
        scale={[1, 1, TORSO_DEPTH_RATIO]}
        castShadow
        receiveShadow
      >
        <meshPhysicalMaterial color={PANTS_COLOR} {...PANTS_MATERIAL} />
      </mesh>
    </group>
  );
}
