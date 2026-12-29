import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import type { Group } from "three";
import { AGENT_ACCENT, type ActivityState, type AgentKind } from "../types";

interface AgentAvatarProps {
  agentKind: AgentKind;
  state: ActivityState;
}

export function AgentAvatar({ agentKind, state }: AgentAvatarProps) {
  const rootRef = useRef<Group>(null);
  const headRef = useRef<Group>(null);
  const leftArmRef = useRef<Group>(null);
  const rightArmRef = useRef<Group>(null);

  const accent = AGENT_ACCENT[agentKind];

  useFrame(({ clock }) => {
    const t = clock.getElapsedTime();
    if (!rootRef.current || !headRef.current || !leftArmRef.current || !rightArmRef.current) {
      return;
    }

    // Reset baseline seated pose
    rootRef.current.position.y = state === "waiting_approval" ? 0.22 : 0;
    headRef.current.rotation.set(0, 0, 0);
    leftArmRef.current.rotation.set(-0.6, 0, 0);
    rightArmRef.current.rotation.set(-0.6, 0, 0);

    switch (state) {
      case "coding":
      case "terminal": {
        const speed = state === "coding" ? 14 : 9;
        leftArmRef.current.rotation.x = -0.85 + Math.sin(t * speed) * 0.22;
        rightArmRef.current.rotation.x = -0.85 + Math.cos(t * speed) * 0.22;
        headRef.current.rotation.x = 0.12;
        break;
      }
      case "reading":
      case "browsing": {
        headRef.current.rotation.y = Math.sin(t * 1.8) * 0.35;
        headRef.current.rotation.x = 0.08;
        break;
      }
      case "thinking": {
        headRef.current.rotation.z = Math.sin(t * 2.2) * 0.08;
        rootRef.current.position.y = Math.sin(t * 2.0) * 0.025;
        break;
      }
      case "waiting_approval": {
        rightArmRef.current.rotation.x = -2.6;
        rightArmRef.current.rotation.z = Math.sin(t * 7.5) * 0.35 - 0.2;
        headRef.current.rotation.y = Math.sin(t * 2.5) * 0.2;
        break;
      }
      case "error": {
        headRef.current.rotation.x = 0.45;
        leftArmRef.current.rotation.x = -1.6;
        rightArmRef.current.rotation.x = -1.6;
        break;
      }
      case "idle": {
        headRef.current.rotation.y = Math.sin(t * 0.7) * 0.15;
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
    <group ref={rootRef} position={[0, 0, 0.58]}>
      {/* Torso */}
      <mesh position={[0, 0.78, 0]} castShadow>
        <boxGeometry args={[0.42, 0.48, 0.24]} />
        <meshStandardMaterial color={accent} roughness={0.55} />
      </mesh>

      {/* Collar / Accent Stripe */}
      <mesh position={[0, 0.98, -0.02]} castShadow>
        <boxGeometry args={[0.26, 0.08, 0.25]} />
        <meshStandardMaterial color="#e2e8f0" roughness={0.6} />
      </mesh>

      {/* Head */}
      <group ref={headRef} position={[0, 1.22, 0]}>
        <mesh castShadow>
          <boxGeometry args={[0.32, 0.32, 0.32]} />
          <meshStandardMaterial color="#f1d3b3" roughness={0.65} />
        </mesh>
        {/* Visor / Glasses facing the monitors (-Z) */}
        <mesh position={[0, 0.02, -0.165]}>
          <boxGeometry args={[0.26, 0.08, 0.03]} />
          <meshStandardMaterial color="#0f172a" roughness={0.2} metalness={0.6} />
        </mesh>
        {/* Cap / Hair */}
        <mesh position={[0, 0.15, 0.01]} castShadow>
          <boxGeometry args={[0.34, 0.08, 0.34]} />
          <meshStandardMaterial color={accent} roughness={0.5} />
        </mesh>
      </group>

      {/* Left Arm */}
      <group ref={leftArmRef} position={[-0.27, 0.92, -0.04]}>
        <mesh position={[0, -0.16, 0]} castShadow>
          <boxGeometry args={[0.11, 0.36, 0.11]} />
          <meshStandardMaterial color={accent} roughness={0.6} />
        </mesh>
      </group>

      {/* Right Arm */}
      <group ref={rightArmRef} position={[0.27, 0.92, -0.04]}>
        <mesh position={[0, -0.16, 0]} castShadow>
          <boxGeometry args={[0.11, 0.36, 0.11]} />
          <meshStandardMaterial color={accent} roughness={0.6} />
        </mesh>
      </group>

      {/* Seated Legs */}
      <mesh position={[-0.1, 0.42, -0.12]} castShadow>
        <boxGeometry args={[0.14, 0.14, 0.38]} />
        <meshStandardMaterial color="#1e293b" roughness={0.8} />
      </mesh>
      <mesh position={[0.1, 0.42, -0.12]} castShadow>
        <boxGeometry args={[0.14, 0.14, 0.38]} />
        <meshStandardMaterial color="#1e293b" roughness={0.8} />
      </mesh>
    </group>
  );
}
