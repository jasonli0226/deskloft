import { RoundedBox } from "@react-three/drei";
import {
  AGENT_ACCENT,
  STATE_COLOR,
  type AgentSession,
} from "../types";
import { AgentAvatar } from "./AgentAvatar";
import { StatusBadge3D } from "./StatusBadge3D";
import { WorkstationComputer } from "./WorkstationComputer";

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
  const stateColor = STATE_COLOR[session.state];
  const accent = AGENT_ACCENT[session.agentKind];
  const isUrgent =
    session.state === "waiting_approval" || session.state === "error";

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
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.018, 0.2]}>
          <ringGeometry args={[1.22, 1.36, 40]} />
          <meshBasicMaterial color={accent} />
        </mesh>
      )}

      {/* Modern Oak + White Steel Studio Desk in front of buddy (+Z) */}
      <group position={[0, 0, 0.48]}>
        {/* Warm Oak Tabletop */}
        <RoundedBox
          args={[1.82, 0.075, 0.78]}
          radius={0.03}
          smoothness={4}
          position={[0, 0.62, 0]}
          castShadow
          receiveShadow
        >
          <meshStandardMaterial color="#e6ccb2" roughness={0.58} />
        </RoundedBox>

        {/* Agent Accent Front Edge Strip */}
        <RoundedBox
          args={[1.64, 0.024, 0.025]}
          radius={0.01}
          smoothness={2}
          position={[0, 0.62, 0.392]}
        >
          <meshStandardMaterial
            color={accent}
            emissive={accent}
            emissiveIntensity={0.35}
          />
        </RoundedBox>

        {/* Modesty Cable Tray under Desk */}
        <mesh position={[0, 0.52, 0.24]} castShadow>
          <boxGeometry args={[1.38, 0.08, 0.08]} />
          <meshStandardMaterial color="#475569" roughness={0.6} />
        </mesh>

        {/* A-Frame Steel Office Desk Legs */}
        {[-0.8, 0.8].map((x, idx) => (
          <group key={idx} position={[x, 0, 0]}>
            <mesh position={[0, 0.31, -0.28]} castShadow>
              <cylinderGeometry args={[0.028, 0.028, 0.62, 12]} />
              <meshStandardMaterial color="#475569" metalness={0.45} roughness={0.4} />
            </mesh>
            <mesh position={[0, 0.31, 0.28]} castShadow>
              <cylinderGeometry args={[0.028, 0.028, 0.62, 12]} />
              <meshStandardMaterial color="#475569" metalness={0.45} roughness={0.4} />
            </mesh>
            <mesh position={[0, 0.02, 0]} castShadow>
              <boxGeometry args={[0.05, 0.035, 0.62]} />
              <meshStandardMaterial color="#334155" metalness={0.45} roughness={0.4} />
            </mesh>
          </group>
        ))}

        {/* Under-Desk Rolling Drawer Pedestal (right side) */}
        <RoundedBox
          args={[0.36, 0.48, 0.52]}
          radius={0.03}
          smoothness={2}
          position={[0.58, 0.28, 0.02]}
          castShadow
        >
          <meshStandardMaterial color="#f8fafc" roughness={0.55} />
        </RoundedBox>
        {[0.4, 0.24].map((y, idx) => (
          <mesh key={idx} position={[0.58, y, 0.286]}>
            <boxGeometry args={[0.14, 0.018, 0.018]} />
            <meshStandardMaterial color="#94a3b8" metalness={0.5} roughness={0.35} />
          </mesh>
        ))}

        {/* Detailed Computer Rig (Monitor on Stand, Laptop, Keyboard, Mouse, Mug, Beacon) */}
        <WorkstationComputer
          state={session.state}
          stateColor={stateColor}
          accentColor={accent}
        />
      </group>

      {/* Rolling Ergonomic Office Chair behind buddy */}
      <group position={[0, 0, -0.18]}>
        {/* Seat Cushion */}
        <RoundedBox
          args={[0.52, 0.08, 0.48]}
          radius={0.035}
          smoothness={4}
          position={[0, 0.36, 0]}
          castShadow
        >
          <meshStandardMaterial color="#334155" roughness={0.75} />
        </RoundedBox>
        {/* Ergonomic Mesh Backrest */}
        <RoundedBox
          args={[0.46, 0.48, 0.075]}
          radius={0.035}
          smoothness={4}
          position={[0, 0.64, -0.21]}
          castShadow
        >
          <meshStandardMaterial color="#475569" roughness={0.7} />
        </RoundedBox>
        {/* Armrests */}
        {[-0.27, 0.27].map((x, idx) => (
          <RoundedBox
            key={idx}
            args={[0.055, 0.04, 0.32]}
            radius={0.015}
            smoothness={2}
            position={[x, 0.5, -0.02]}
            castShadow
          >
            <meshStandardMaterial color="#1e293b" roughness={0.6} />
          </RoundedBox>
        ))}
        {/* Pneumatic Cylinder */}
        <mesh position={[0, 0.19, 0]}>
          <cylinderGeometry args={[0.034, 0.034, 0.32, 12]} />
          <meshStandardMaterial color="#64748b" metalness={0.6} roughness={0.3} />
        </mesh>
        {/* 5-Star Rolling Caster Base */}
        {[0, 1, 2, 3, 4].map((i) => {
          const angle = (i * Math.PI * 2) / 5;
          return (
            <group key={i} rotation={[0, angle, 0]}>
              <mesh position={[0, 0.05, 0.15]} rotation={[0.12, 0, 0]} castShadow>
                <boxGeometry args={[0.035, 0.03, 0.28]} />
                <meshStandardMaterial color="#334155" metalness={0.5} roughness={0.4} />
              </mesh>
              <mesh position={[0, 0.025, 0.27]}>
                <sphereGeometry args={[0.026, 8, 8]} />
                <meshStandardMaterial color="#0f172a" roughness={0.6} />
              </mesh>
            </group>
          );
        })}
      </group>

      {/* Adorable Chibi Vinyl Agent Buddy */}
      <AgentAvatar agentKind={session.agentKind} state={session.state} />

      {/* Overhead 3D Billboard Status Pill */}
      <StatusBadge3D
        label={`${session.displayName} · ${STATE_BADGE[session.state]}`}
        accentColor={accent}
        stateColor={stateColor}
        urgent={isUrgent}
        position={[0, 1.94, -0.04]}
      />
    </group>
  );
}
