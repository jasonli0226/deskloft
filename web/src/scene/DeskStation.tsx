import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { RoundedBox } from "@react-three/drei";
import type { MeshStandardMaterial } from "three";
import {
  AGENT_ACCENT,
  STATE_COLOR,
  type AgentSession,
} from "../types";
import { AgentAvatar } from "./AgentAvatar";
import { StatusBadge3D } from "./StatusBadge3D";

interface DeskStationProps {
  session: AgentSession;
  position: [number, number, number];
  selected: boolean;
  onSelect: () => void;
}

const STATE_BADGE: Record<AgentSession["state"], string> = {
  offline: "OFFLINE",
  idle: "IDLE",
  thinking: "THINKING…",
  reading: "READING",
  coding: "CODING",
  terminal: "SHELL",
  browsing: "BROWSING",
  waiting_approval: "? APPROVAL",
  error: "! ERROR",
};

export function DeskStation({
  session,
  position,
  selected,
  onSelect,
}: DeskStationProps) {
  const screenLeftRef = useRef<MeshStandardMaterial>(null);
  const screenRightRef = useRef<MeshStandardMaterial>(null);
  const beaconMatRef = useRef<MeshStandardMaterial>(null);

  const stateColor = STATE_COLOR[session.state];
  const accent = AGENT_ACCENT[session.agentKind];
  const isUrgent =
    session.state === "waiting_approval" || session.state === "error";
  const isActive =
    session.state !== "offline" && session.state !== "idle";

  useFrame(({ clock }) => {
    const t = clock.getElapsedTime();
    const screenIntensity = isActive ? 0.95 + Math.sin(t * 4.0) * 0.25 : 0.14;
    if (screenLeftRef.current) {
      screenLeftRef.current.emissiveIntensity = screenIntensity;
    }
    if (screenRightRef.current) {
      screenRightRef.current.emissiveIntensity = screenIntensity * 0.85;
    }
    if (beaconMatRef.current) {
      beaconMatRef.current.emissiveIntensity = isUrgent
        ? 1.6 + Math.sin(t * 9.5) * 1.1
        : 0.35;
    }
  });

  return (
    <group
      position={position}
      onClick={(e) => {
        e.stopPropagation();
        onSelect();
      }}
    >
      {/* Selection Ring on Floor */}
      {selected && (
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.015, 0.2]}>
          <ringGeometry args={[1.18, 1.32, 40]} />
          <meshBasicMaterial color={accent} />
        </mesh>
      )}

      {/* Soft Rounded Desk positioned in front of the buddy (+Z) so we see their cute face */}
      <group position={[0, 0, 0.48]}>
        <RoundedBox
          args={[1.72, 0.08, 0.72]}
          radius={0.035}
          smoothness={4}
          position={[0, 0.62, 0]}
          castShadow
          receiveShadow
        >
          <meshStandardMaterial color="#f8fafc" roughness={0.45} />
        </RoundedBox>

        {/* Front Accent Trim */}
        <RoundedBox
          args={[1.56, 0.028, 0.03]}
          radius={0.012}
          smoothness={3}
          position={[0, 0.62, 0.365]}
        >
          <meshStandardMaterial
            color={accent}
            emissive={accent}
            emissiveIntensity={0.35}
          />
        </RoundedBox>

        {/* Sleek Rounded Legs */}
        {[
          [-0.74, 0.31, -0.26],
          [0.74, 0.31, -0.26],
          [-0.74, 0.31, 0.26],
          [0.74, 0.31, 0.26],
        ].map(([x, y, z], idx) => (
          <mesh key={idx} position={[x, y, z]} castShadow>
            <cylinderGeometry args={[0.032, 0.028, 0.62, 12]} />
            <meshStandardMaterial color="#94a3b8" metalness={0.3} roughness={0.4} />
          </mesh>
        ))}

        {/* Angled Low-Profile Dual Wing Monitors (angled outward so face stays unobstructed!) */}
        <group position={[-0.56, 0.84, 0.06]} rotation={[0, 0.46, 0]}>
          <RoundedBox args={[0.5, 0.3, 0.04]} radius={0.018} smoothness={3} castShadow>
            <meshStandardMaterial color="#334155" roughness={0.4} />
          </RoundedBox>
          {/* Glowing Screen Facing Buddy (-Z) + Back Accent Halo (+Z) */}
          <mesh position={[0, 0, -0.024]} rotation={[0, Math.PI, 0]}>
            <planeGeometry args={[0.44, 0.24]} />
            <meshStandardMaterial
              ref={screenLeftRef}
              color="#0f172a"
              emissive={stateColor}
              emissiveIntensity={0.9}
            />
          </mesh>
          <mesh position={[0, 0, 0.022]}>
            <planeGeometry args={[0.16, 0.04]} />
            <meshStandardMaterial
              color={stateColor}
              emissive={stateColor}
              emissiveIntensity={isActive ? 0.8 : 0.15}
            />
          </mesh>
        </group>

        <group position={[0.56, 0.84, 0.06]} rotation={[0, -0.46, 0]}>
          <RoundedBox args={[0.5, 0.3, 0.04]} radius={0.018} smoothness={3} castShadow>
            <meshStandardMaterial color="#334155" roughness={0.4} />
          </RoundedBox>
          <mesh position={[0, 0, -0.024]} rotation={[0, Math.PI, 0]}>
            <planeGeometry args={[0.44, 0.24]} />
            <meshStandardMaterial
              ref={screenRightRef}
              color="#0f172a"
              emissive={stateColor}
              emissiveIntensity={0.75}
            />
          </mesh>
          <mesh position={[0, 0, 0.022]}>
            <planeGeometry args={[0.16, 0.04]} />
            <meshStandardMaterial
              color={stateColor}
              emissive={stateColor}
              emissiveIntensity={isActive ? 0.8 : 0.15}
            />
          </mesh>
        </group>

        {/* Compact Mechanical Keyboard */}
        <RoundedBox
          args={[0.44, 0.028, 0.16]}
          radius={0.01}
          smoothness={2}
          position={[0, 0.675, -0.1]}
          castShadow
        >
          <meshStandardMaterial color="#cbd5e1" roughness={0.5} />
        </RoundedBox>

        {/* Cute Rounded Status Lamp Orb */}
        <mesh position={[0.74, 0.72, 0.22]} castShadow>
          <sphereGeometry args={[0.065, 16, 14]} />
          <meshStandardMaterial
            ref={beaconMatRef}
            color={stateColor}
            emissive={stateColor}
            emissiveIntensity={0.4}
          />
        </mesh>
      </group>

      {/* Cute Rounded Swivel Chair behind buddy */}
      <group position={[0, 0, -0.18]}>
        <RoundedBox
          args={[0.5, 0.08, 0.46]}
          radius={0.035}
          smoothness={4}
          position={[0, 0.36, 0]}
          castShadow
        >
          <meshStandardMaterial color="#e2e8f0" roughness={0.6} />
        </RoundedBox>
        <RoundedBox
          args={[0.44, 0.44, 0.08]}
          radius={0.035}
          smoothness={4}
          position={[0, 0.62, -0.2]}
          castShadow
        >
          <meshStandardMaterial color="#e2e8f0" roughness={0.6} />
        </RoundedBox>
        <mesh position={[0, 0.18, 0]}>
          <cylinderGeometry args={[0.036, 0.036, 0.36, 12]} />
          <meshStandardMaterial color="#94a3b8" metalness={0.5} roughness={0.35} />
        </mesh>
      </group>

      {/* Adorable Chibi Vinyl Agent Buddy */}
      <AgentAvatar agentKind={session.agentKind} state={session.state} />

      {/* Overhead 3D Billboard Status Pill */}
      <StatusBadge3D
        label={`${session.displayName} · ${STATE_BADGE[session.state]}`}
        accentColor={accent}
        stateColor={stateColor}
        urgent={isUrgent}
        position={[0, 1.98, -0.05]}
      />
    </group>
  );
}
