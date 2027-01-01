import type { ReactNode, RefObject } from "react";
import * as THREE from "three";
import {
  HAIR_MATERIAL,
  SKIN_COLOR,
  SKIN_EAR_INNER_COLOR,
  SKIN_MATERIAL,
  SKIN_NOSE_COLOR,
} from "./avatarMaterial";
import { NENDOROID_HAIR_LOCKS, buildHairLockGeometry } from "./hairGeometry";

let sharedHeadGeometry: THREE.LatheGeometry | null = null;
let sharedHairLockGeometries: THREE.BufferGeometry[] | null = null;

/**
 * Smooth seamless mochi-cheek head profile (no separate cheek spheres).
 * Gently fuller around y = -0.075 for cute wide Pop Mart / Nendoroid cheeks.
 */
function getSharedHeadGeometry(): THREE.LatheGeometry {
  if (!sharedHeadGeometry) {
    const raw: [number, number][] = [
      [0, -0.31],
      [0.095, -0.304],
      [0.19, -0.278],
      [0.275, -0.226],
      [0.334, -0.15],
      [0.354, -0.068],
      [0.342, 0.025],
      [0.322, 0.115],
      [0.282, 0.2],
      [0.215, 0.272],
      [0.12, 0.316],
      [0, 0.33],
    ];
    const curve = new THREE.SplineCurve(
      raw.map(([r, y]) => new THREE.Vector2(r, y))
    );
    const sampled = curve
      .getPoints(36)
      .map((p) => new THREE.Vector2(Math.max(0, p.x), p.y));
    sampled[0].set(0, -0.31);
    sampled[sampled.length - 1].set(0, 0.33);
    // Keep LatheGeometry's analytic normals so the front seam shades smoothly.
    sharedHeadGeometry = new THREE.LatheGeometry(sampled, 36);
  }
  return sharedHeadGeometry;
}

function getSharedHairLockGeometries(): THREE.BufferGeometry[] {
  if (!sharedHairLockGeometries) {
    sharedHairLockGeometries = NENDOROID_HAIR_LOCKS.map((spec) =>
      buildHairLockGeometry(spec, 16, 10)
    );
  }
  return sharedHairLockGeometries;
}

interface ChibiHeadProps {
  headRef: RefObject<THREE.Group | null>;
  hairColor: string;
  faceTexture: THREE.CanvasTexture;
  children?: ReactNode;
}

/**
 * Pop Mart / Nendoroid-style chibi human head: seamless wide-cheek lathe head,
 * tiny ears and button nose, broad overlapping swept hair locks, and soft round anime eyes.
 */
export function ChibiHead({
  headRef,
  hairColor,
  faceTexture,
  children,
}: ChibiHeadProps) {
  const headGeometry = getSharedHeadGeometry();
  const hairLocks = getSharedHairLockGeometries();

  return (
    <group ref={headRef} position={[0, 1.19, 0.02]}>
      {/* Short cozy skin neck tucking cleanly into the white crewneck collar */}
      <mesh position={[0, -0.33, 0]} castShadow>
        <cylinderGeometry args={[0.072, 0.082, 0.13, 16]} />
        <meshPhysicalMaterial color={SKIN_COLOR} {...SKIN_MATERIAL} />
      </mesh>

      {/* Seamless wide-cheek chibi head */}
      <mesh geometry={headGeometry} scale={[1.08, 0.97, 0.98]} castShadow>
        <meshPhysicalMaterial color={SKIN_COLOR} {...SKIN_MATERIAL} />
      </mesh>

      {/* Subtle tiny button nose */}
      <mesh position={[0, -0.068, 0.344]} scale={[1.05, 0.82, 0.65]}>
        <sphereGeometry args={[0.017, 12, 10]} />
        <meshPhysicalMaterial color={SKIN_NOSE_COLOR} {...SKIN_MATERIAL} />
      </mesh>

      {/* Cute rounded side ears sitting cleanly clear of the hair */}
      {[-1, 1].map((sign) => (
        <group key={`ear-${sign}`} position={[sign * 0.376, -0.062, -0.012]}>
          <mesh scale={[0.72, 1.0, 0.86]} castShadow>
            <sphereGeometry args={[0.068, 16, 14]} />
            <meshPhysicalMaterial color={SKIN_COLOR} {...SKIN_MATERIAL} />
          </mesh>
          <mesh
            position={[sign * 0.014, -0.004, 0.024]}
            scale={[0.58, 0.8, 0.52]}
          >
            <sphereGeometry args={[0.039, 12, 10]} />
            <meshPhysicalMaterial
              color={SKIN_EAR_INNER_COLOR}
              {...SKIN_MATERIAL}
            />
          </mesh>
        </group>
      ))}

      {/* Lower-set soft round Pop Mart / Nendoroid face expression decal */}
      <mesh position={[0, -0.026, 0.004]} scale={[1.09, 0.975, 0.992]}>
        <sphereGeometry
          args={[
            0.352,
            32,
            20,
            Math.PI * 0.22,
            Math.PI * 0.56,
            Math.PI * 0.38,
            Math.PI * 0.46,
          ]}
        />
        <meshBasicMaterial
          map={faceTexture}
          transparent
          toneMapped={false}
          depthWrite={false}
        />
      </mesh>

      {/* Fluffy sculpted Nendoroid anime hair */}
      <group>
        {/* Full fluffy crown & back hair dome */}
        <mesh position={[0, 0.062, -0.042]} scale={[1.13, 1.03, 1.06]} castShadow>
          <sphereGeometry args={[0.356, 32, 24]} />
          <meshPhysicalMaterial color={hairColor} {...HAIR_MATERIAL} />
        </mesh>

        {/* Broad overlapping swept bangs, fluffy temple flares, sideburns, and cowlick */}
        {hairLocks.map((geometry, idx) => (
          <mesh key={idx} geometry={geometry} castShadow>
            <meshPhysicalMaterial color={hairColor} {...HAIR_MATERIAL} />
          </mesh>
        ))}
      </group>

      {children}
    </group>
  );
}
