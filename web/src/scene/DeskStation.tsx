import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { Html } from "@react-three/drei";
import type { MeshStandardMaterial } from "three";
import {
  AGENT_ACCENT,
  STATE_COLOR,
  type AgentSession,
} from "../types";
import { AgentAvatar } from "./AgentAvatar";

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
  const screenMatRef = useRef<MeshStandardMaterial>(null);
  const beaconMatRef = useRef<MeshStandardMaterial>(null);

  const stateColor = STATE_COLOR[session.state];
  const accent = AGENT_ACCENT[session.agentKind];
  const isUrgent =
    session.state === "waiting_approval" || session.state === "error";
  const isActive =
    session.state !== "offline" && session.state !== "idle";

  useFrame(({ clock }) => {
    const t = clock.getElapsedTime();
    if (screenMatRef.current) {
      const base = isActive ? 0.9 : 0.12;
      const pulse = isActive ? Math.sin(t * 4.0) * 0.25 : 0;
      screenMatRef.current.emissiveIntensity = base + pulse;
    }
    if (beaconMatRef.current) {
      beaconMatRef.current.emissiveIntensity = isUrgent
        ? 1.4 + Math.sin(t * 9.0) * 1.1
        : 0.15;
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
          <ringGeometry args={[1.15, 1.28, 32]} />
          <meshBasicMaterial color={accent} />
        </mesh>
      )}

      {/* Desk Top */}
      <mesh position={[0, 0.72, 0]} castShadow receiveShadow>
        <boxGeometry args={[1.65, 0.07, 0.82]} />
        <meshStandardMaterial color="#334155" roughness={0.65} />
      </mesh>

      {/* Desk Accent Strip */}
      <mesh position={[0, 0.72, 0.415]}>
        <boxGeometry args={[1.65, 0.03, 0.02]} />
        <meshStandardMaterial
          color={accent}
          emissive={accent}
          emissiveIntensity={0.45}
        />
      </mesh>

      {/* Desk Legs */}
      {[
        [-0.74, 0.36, -0.34],
        [0.74, 0.36, -0.34],
        [-0.74, 0.36, 0.34],
        [0.74, 0.36, 0.34],
      ].map(([x, y, z], idx) => (
        <mesh key={idx} position={[x, y, z]} castShadow>
          <boxGeometry args={[0.07, 0.72, 0.07]} />
          <meshStandardMaterial color="#1e293b" metalness={0.4} roughness={0.5} />
        </mesh>
      ))}

      {/* Dual Monitors */}
      <group position={[-0.32, 1.02, -0.18]} rotation={[0, 0.14, 0]}>
        <mesh castShadow>
          <boxGeometry args={[0.58, 0.36, 0.04]} />
          <meshStandardMaterial color="#0f172a" roughness={0.4} />
        </mesh>
        <mesh position={[0, 0, 0.025]}>
          <planeGeometry args={[0.52, 0.3]} />
          <meshStandardMaterial
            ref={screenMatRef}
            color="#0f172a"
            emissive={stateColor}
            emissiveIntensity={0.8}
          />
        </mesh>
      </group>

      <group position={[0.32, 1.02, -0.18]} rotation={[0, -0.14, 0]}>
        <mesh castShadow>
          <boxGeometry args={[0.58, 0.36, 0.04]} />
          <meshStandardMaterial color="#0f172a" roughness={0.4} />
        </mesh>
        <mesh position={[0, 0, 0.025]}>
          <planeGeometry args={[0.52, 0.3]} />
          <meshStandardMaterial
            color="#0f172a"
            emissive={stateColor}
            emissiveIntensity={isActive ? 0.55 : 0.08}
          />
        </mesh>
      </group>

      {/* Keyboard */}
      <mesh position={[0, 0.77, 0.12]} castShadow>
        <boxGeometry args={[0.46, 0.025, 0.16]} />
        <meshStandardMaterial color="#1e293b" roughness={0.5} />
      </mesh>

      {/* Status Beacon Lamp (corner of desk) */}
      <mesh position={[0.68, 0.84, -0.26]} castShadow>
        <cylinderGeometry args={[0.055, 0.07, 0.16, 12]} />
        <meshStandardMaterial
          ref={beaconMatRef}
          color={stateColor}
          emissive={stateColor}
          emissiveIntensity={0.25}
        />
      </mesh>

      {/* Swivel Chair */}
      <group position={[0, 0, 0.62]}>
        <mesh position={[0, 0.42, 0]} castShadow>
          <boxGeometry args={[0.48, 0.07, 0.46]} />
          <meshStandardMaterial color="#1e293b" roughness={0.75} />
        </mesh>
        <mesh position={[0, 0.74, 0.2]} castShadow>
          <boxGeometry args={[0.46, 0.56, 0.07]} />
          <meshStandardMaterial color="#1e293b" roughness={0.75} />
        </mesh>
        <mesh position={[0, 0.21, 0]}>
          <cylinderGeometry args={[0.04, 0.04, 0.42, 8]} />
          <meshStandardMaterial color="#475569" metalness={0.6} roughness={0.3} />
        </mesh>
      </group>

      {/* Low-Poly Agent Avatar */}
      <AgentAvatar agentKind={session.agentKind} state={session.state} />

      {/* Overhead Diegetic Status Pill */}
      <Html
        position={[0, 1.88, 0.2]}
        center
        distanceFactor={11}
        zIndexRange={[10, 0]}
      >
        <div
          className="badge-3d"
          style={{
            borderColor: stateColor,
            boxShadow: isUrgent ? `0 0 14px ${stateColor}` : undefined,
          }}
        >
          <span
            className="dot"
            style={{ background: accent, marginRight: 6 }}
          />
          {session.displayName} · {STATE_BADGE[session.state]}
        </div>
      </Html>
    </group>
  );
}
