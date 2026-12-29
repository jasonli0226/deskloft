import { useEffect, useRef, useState } from "react";
import { useFrame } from "@react-three/fiber";
import type { Group } from "three";
import { AGENT_ACCENT, type ActivityState, type AgentKind } from "../types";
import { getFaceTexture, stateToExpression } from "./FaceExpression";

interface AgentAvatarProps {
  agentKind: AgentKind;
  state: ActivityState;
}

interface ChibiArmProps {
  side: "left" | "right";
  color: string;
  armRef: React.RefObject<Group | null>;
}

/**
 * Smooth vinyl chibi arm + oversized sculpted mitten hand with thumb,
 * hanging along -Y in local space so negative X rotation swings forward (+Z) onto the desk.
 */
function ChibiArm({ side, color, armRef }: ChibiArmProps) {
  const sign = side === "left" ? -1 : 1;

  return (
    <group ref={armRef} position={[sign * 0.23, 0.77, 0.04]}>
      {/* Smooth shoulder blend */}
      <mesh castShadow>
        <sphereGeometry args={[0.072, 16, 14]} />
        <meshPhysicalMaterial
          color={color}
          roughness={0.28}
          metalness={0.02}
          clearcoat={0.32}
          clearcoatRoughness={0.28}
        />
      </mesh>

      {/* Plump tapered vinyl arm */}
      <mesh position={[sign * 0.02, -0.11, 0]} rotation={[0, 0, sign * 0.14]} castShadow>
        <cylinderGeometry args={[0.058, 0.072, 0.22, 16]} />
        <meshPhysicalMaterial
          color={color}
          roughness={0.28}
          metalness={0.02}
          clearcoat={0.32}
          clearcoatRoughness={0.28}
        />
      </mesh>

      {/* Expressive Oversized Mitten Hand (palm + rounded finger pad + distinct thumb) */}
      <group position={[sign * 0.045, -0.25, 0.015]} rotation={[0.18, 0, sign * 0.08]}>
        {/* Main rounded palm */}
        <mesh scale={[1.05, 1.15, 0.74]} castShadow>
          <sphereGeometry args={[0.086, 18, 16]} />
          <meshPhysicalMaterial
            color={color}
            roughness={0.26}
            metalness={0.02}
            clearcoat={0.34}
            clearcoatRoughness={0.26}
          />
        </mesh>

        {/* Soft finger-pad extension for expressive mitten silhouette */}
        <mesh position={[sign * 0.01, -0.068, 0.008]} scale={[0.92, 0.85, 0.65]} castShadow>
          <sphereGeometry args={[0.064, 16, 14]} />
          <meshPhysicalMaterial
            color={color}
            roughness={0.26}
            metalness={0.02}
            clearcoat={0.34}
            clearcoatRoughness={0.26}
          />
        </mesh>

        {/* Distinct cute tapered thumb on the inner side */}
        <mesh
          position={[-sign * 0.072, -0.015, 0.022]}
          rotation={[0.25, 0, -sign * 0.85]}
          castShadow
        >
          <capsuleGeometry args={[0.028, 0.052, 8, 12]} />
          <meshPhysicalMaterial
            color={color}
            roughness={0.26}
            metalness={0.02}
            clearcoat={0.34}
            clearcoatRoughness={0.26}
          />
        </mesh>
      </group>
    </group>
  );
}

export function AgentAvatar({ agentKind, state }: AgentAvatarProps) {
  const rootRef = useRef<Group>(null);
  const headRef = useRef<Group>(null);
  const leftArmRef = useRef<Group>(null);
  const rightArmRef = useRef<Group>(null);
  const [blinking, setBlinking] = useState(false);

  const color = AGENT_ACCENT[agentKind];
  const expr = stateToExpression(state, blinking);
  const faceTexture = getFaceTexture(expr);

  // Occasional natural eye blink
  useEffect(() => {
    const id = window.setInterval(() => {
      setBlinking(true);
      window.setTimeout(() => setBlinking(false), 140);
    }, 3400 + Math.random() * 1800);
    return () => window.clearInterval(id);
  }, []);

  useFrame(({ clock }) => {
    const t = clock.getElapsedTime();
    if (
      !rootRef.current ||
      !headRef.current ||
      !leftArmRef.current ||
      !rightArmRef.current
    ) {
      return;
    }

    // Gentle idle breathing squash-and-stretch
    const breathe = Math.sin(t * 2.4) * 0.022;
    rootRef.current.scale.set(1 - breathe * 0.5, 1 + breathe, 1 - breathe * 0.5);
    rootRef.current.position.y = 0;

    // Baseline relaxed forward posture (negative X rotates -Y arm forward toward +Z)
    headRef.current.rotation.set(0, 0, 0);
    leftArmRef.current.rotation.set(-0.55, 0, -0.18);
    rightArmRef.current.rotation.set(-0.55, 0, 0.18);

    switch (state) {
      case "coding":
      case "terminal": {
        const speed = state === "coding" ? 14 : 9.5;
        // Both mitten hands reach forward over keyboard and tap rhythmically
        leftArmRef.current.rotation.x = -1.08 + Math.sin(t * speed) * 0.18;
        leftArmRef.current.rotation.z = 0.24;
        rightArmRef.current.rotation.x = -1.08 + Math.cos(t * speed) * 0.18;
        rightArmRef.current.rotation.z = -0.24;
        headRef.current.rotation.x = 0.09 + Math.sin(t * 4.5) * 0.035;
        headRef.current.rotation.z = Math.sin(t * 2.8) * 0.055;
        break;
      }
      case "reading":
      case "browsing": {
        // Right hand gently moves mouse on desk, left hand rests forward
        headRef.current.rotation.y = Math.sin(t * 1.9) * 0.3;
        headRef.current.rotation.x = 0.05;
        leftArmRef.current.rotation.x = -0.82;
        leftArmRef.current.rotation.z = 0.16;
        rightArmRef.current.rotation.x = -1.02;
        rightArmRef.current.rotation.z = -0.14 + Math.sin(t * 2.6) * 0.12;
        break;
      }
      case "thinking": {
        // Cute hand-on-chin pose with right mitten, left rests on desk
        headRef.current.rotation.z = Math.sin(t * 2.0) * 0.1;
        headRef.current.rotation.x = -0.06;
        leftArmRef.current.rotation.x = -0.85;
        leftArmRef.current.rotation.z = 0.18;
        rightArmRef.current.rotation.x = -1.92 + Math.sin(t * 2.0) * 0.05;
        rightArmRef.current.rotation.z = -0.52;
        break;
      }
      case "waiting_approval": {
        // Excited hop + both oversized mitten hands raised high waving!
        rootRef.current.position.y = Math.abs(Math.sin(t * 6.2)) * 0.15;
        leftArmRef.current.rotation.x = -2.65;
        leftArmRef.current.rotation.z = -0.45 + Math.sin(t * 9) * 0.28;
        rightArmRef.current.rotation.x = -2.65;
        rightArmRef.current.rotation.z = 0.45 - Math.sin(t * 9) * 0.28;
        headRef.current.rotation.z = Math.sin(t * 5) * 0.12;
        break;
      }
      case "error": {
        // Cute "oh no!" hands raised near cheeks + dizzy head shake
        headRef.current.rotation.x = 0.14;
        headRef.current.rotation.z = Math.sin(t * 9) * 0.11;
        leftArmRef.current.rotation.x = -2.1;
        leftArmRef.current.rotation.z = 0.42;
        rightArmRef.current.rotation.x = -2.1;
        rightArmRef.current.rotation.z = -0.42;
        break;
      }
      case "idle": {
        headRef.current.rotation.z = Math.sin(t * 1.1) * 0.07;
        headRef.current.rotation.y = Math.sin(t * 0.8) * 0.12;
        leftArmRef.current.rotation.x = -0.42;
        leftArmRef.current.rotation.z = -0.22;
        rightArmRef.current.rotation.x = -0.42;
        rightArmRef.current.rotation.z = 0.22;
        break;
      }
      default:
        break;
    }
  });

  if (state === "offline") {
    return null;
  }

  return (
    <group ref={rootRef} position={[0, 0, -0.14]}>
      {/* Cute Pear / Bean Vinyl Torso */}
      <mesh position={[0, 0.66, 0]} scale={[1.05, 1.15, 0.9]} castShadow>
        <sphereGeometry args={[0.22, 24, 20]} />
        <meshPhysicalMaterial
          color={color}
          roughness={0.3}
          metalness={0.02}
          clearcoat={0.28}
          clearcoatRoughness={0.3}
        />
      </mesh>

      {/* Subtle Glowing Chest Emblem */}
      <mesh position={[0, 0.68, 0.195]}>
        <torusGeometry args={[0.055, 0.012, 10, 20]} />
        <meshBasicMaterial color="#ffffff" transparent opacity={0.5} />
      </mesh>

      {/* Big Oversized Pillowy Squircle Head */}
      <group ref={headRef} position={[0, 1.2, 0.02]}>
        <mesh scale={[1.26, 0.98, 0.96]} castShadow>
          <sphereGeometry args={[0.35, 32, 24]} />
          <meshPhysicalMaterial
            color={color}
            roughness={0.28}
            metalness={0.02}
            clearcoat={0.32}
            clearcoatRoughness={0.28}
          />
        </mesh>

        {/* Curved Glowing White Face Patch hugging the front (+Z) of the head */}
        <mesh scale={[1.268, 0.988, 0.968]}>
          <sphereGeometry
            args={[
              0.356,
              32,
              20,
              Math.PI * 0.14,
              Math.PI * 0.72,
              Math.PI * 0.25,
              Math.PI * 0.52,
            ]}
          />
          <meshBasicMaterial
            map={faceTexture}
            transparent
            toneMapped={false}
            depthWrite={false}
          />
        </mesh>
      </group>

      {/* Expressive Vinyl Arms & Sculpted Mitten Hands */}
      <ChibiArm side="left" color={color} armRef={leftArmRef} />
      <ChibiArm side="right" color={color} armRef={rightArmRef} />

      {/* Stubby Cute Seated Legs */}
      <mesh position={[-0.1, 0.42, 0.14]} rotation={[1.25, 0, 0.12]} castShadow>
        <capsuleGeometry args={[0.058, 0.18, 10, 14]} />
        <meshPhysicalMaterial color={color} roughness={0.32} clearcoat={0.24} />
      </mesh>
      <mesh position={[0.1, 0.42, 0.14]} rotation={[1.25, 0, -0.12]} castShadow>
        <capsuleGeometry args={[0.058, 0.18, 10, 14]} />
        <meshPhysicalMaterial color={color} roughness={0.32} clearcoat={0.24} />
      </mesh>
    </group>
  );
}
