import { useEffect, useRef, useState } from "react";
import { useFrame } from "@react-three/fiber";
import type { Group } from "three";
import { AGENT_ACCENT, type ActivityState, type AgentKind } from "../types";
import { getFaceTexture, stateToExpression } from "./FaceExpression";

interface AgentAvatarProps {
  agentKind: AgentKind;
  state: ActivityState;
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
    const breathe = Math.sin(t * 2.4) * 0.025;
    rootRef.current.scale.set(1 - breathe * 0.5, 1 + breathe, 1 - breathe * 0.5);
    rootRef.current.position.y = 0;

    headRef.current.rotation.set(0, 0, 0);
    leftArmRef.current.rotation.set(0.55, 0, 0.25);
    rightArmRef.current.rotation.set(0.55, 0, -0.25);

    switch (state) {
      case "coding":
      case "terminal": {
        const speed = state === "coding" ? 15 : 10;
        leftArmRef.current.rotation.x = 0.85 + Math.sin(t * speed) * 0.26;
        rightArmRef.current.rotation.x = 0.85 + Math.cos(t * speed) * 0.26;
        headRef.current.rotation.x = 0.1 + Math.sin(t * 5) * 0.04;
        headRef.current.rotation.z = Math.sin(t * 3.2) * 0.06;
        break;
      }
      case "reading":
      case "browsing": {
        headRef.current.rotation.y = Math.sin(t * 2.0) * 0.34;
        headRef.current.rotation.x = 0.06;
        leftArmRef.current.rotation.x = 0.65;
        rightArmRef.current.rotation.x = 0.65;
        break;
      }
      case "thinking": {
        headRef.current.rotation.z = Math.sin(t * 2.1) * 0.12;
        headRef.current.rotation.x = -0.08;
        rightArmRef.current.rotation.x = 1.35;
        rightArmRef.current.rotation.z = 0.35;
        break;
      }
      case "waiting_approval": {
        // Excited hop + waving both stubby arms toward the user!
        rootRef.current.position.y = Math.abs(Math.sin(t * 6.5)) * 0.16;
        leftArmRef.current.rotation.x = -2.35;
        leftArmRef.current.rotation.z = 0.45 + Math.sin(t * 9) * 0.3;
        rightArmRef.current.rotation.x = -2.35;
        rightArmRef.current.rotation.z = -0.45 - Math.sin(t * 9) * 0.3;
        headRef.current.rotation.z = Math.sin(t * 5) * 0.14;
        break;
      }
      case "error": {
        // Dizzy head tilt + cute hands near cheeks
        headRef.current.rotation.x = 0.16;
        headRef.current.rotation.z = Math.sin(t * 10) * 0.12;
        leftArmRef.current.rotation.x = -1.35;
        leftArmRef.current.rotation.z = 0.35;
        rightArmRef.current.rotation.x = -1.35;
        rightArmRef.current.rotation.z = -0.35;
        break;
      }
      case "idle": {
        headRef.current.rotation.z = Math.sin(t * 1.1) * 0.08;
        headRef.current.rotation.y = Math.sin(t * 0.8) * 0.12;
        leftArmRef.current.rotation.x = 0.25;
        rightArmRef.current.rotation.x = 0.25;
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
          roughness={0.32}
          metalness={0.02}
          clearcoat={0.28}
          clearcoatRoughness={0.32}
        />
      </mesh>

      {/* Subtle Glowing Chest Emblem (nod to reference buddy) */}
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

      {/* Chubby Left Arm + Oversized Mitten Hand */}
      <group ref={leftArmRef} position={[-0.24, 0.78, 0.04]}>
        <mesh position={[-0.04, -0.11, 0.04]} rotation={[0.3, 0, 0.25]} castShadow>
          <capsuleGeometry args={[0.065, 0.16, 10, 14]} />
          <meshPhysicalMaterial
            color={color}
            roughness={0.32}
            clearcoat={0.25}
          />
        </mesh>
        {/* Mitten Hand + Tiny Thumb */}
        <mesh position={[-0.08, -0.24, 0.11]} scale={[1.1, 0.95, 1.15]} castShadow>
          <sphereGeometry args={[0.09, 16, 14]} />
          <meshPhysicalMaterial
            color={color}
            roughness={0.3}
            clearcoat={0.28}
          />
        </mesh>
        <mesh position={[-0.01, -0.22, 0.17]} castShadow>
          <sphereGeometry args={[0.042, 12, 10]} />
          <meshPhysicalMaterial color={color} roughness={0.3} clearcoat={0.28} />
        </mesh>
      </group>

      {/* Chubby Right Arm + Oversized Mitten Hand */}
      <group ref={rightArmRef} position={[0.24, 0.78, 0.04]}>
        <mesh position={[0.04, -0.11, 0.04]} rotation={[0.3, 0, -0.25]} castShadow>
          <capsuleGeometry args={[0.065, 0.16, 10, 14]} />
          <meshPhysicalMaterial
            color={color}
            roughness={0.32}
            clearcoat={0.25}
          />
        </mesh>
        {/* Mitten Hand + Tiny Thumb */}
        <mesh position={[0.08, -0.24, 0.11]} scale={[1.1, 0.95, 1.15]} castShadow>
          <sphereGeometry args={[0.09, 16, 14]} />
          <meshPhysicalMaterial
            color={color}
            roughness={0.3}
            clearcoat={0.28}
          />
        </mesh>
        <mesh position={[0.01, -0.22, 0.17]} castShadow>
          <sphereGeometry args={[0.042, 12, 10]} />
          <meshPhysicalMaterial color={color} roughness={0.3} clearcoat={0.28} />
        </mesh>
      </group>

      {/* Stubby Cute Seated Legs */}
      <mesh position={[-0.1, 0.42, 0.14]} rotation={[1.25, 0, 0.12]} castShadow>
        <capsuleGeometry args={[0.058, 0.18, 10, 14]} />
        <meshPhysicalMaterial color={color} roughness={0.34} clearcoat={0.22} />
      </mesh>
      <mesh position={[0.1, 0.42, 0.14]} rotation={[1.25, 0, -0.12]} castShadow>
        <capsuleGeometry args={[0.058, 0.18, 10, 14]} />
        <meshPhysicalMaterial color={color} roughness={0.34} clearcoat={0.22} />
      </mesh>
    </group>
  );
}
