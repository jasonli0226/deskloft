import { RoundedBox } from "@react-three/drei";
import {
  AGENT_ACCENT,
  STATE_COLOR,
  type AgentSession,
} from "../types";
import { WorkstationComputer } from "./WorkstationComputer";

interface DeskStationProps {
  session: AgentSession;
  position: [number, number, number];
  selected: boolean;
  screenBoost: number;
  onSelect: () => void;
}

export function DeskStation({
  session,
  position,
  selected,
  screenBoost,
  onSelect,
}: DeskStationProps) {
  const stateColor = STATE_COLOR[session.state];
  const accent = AGENT_ACCENT[session.agentKind];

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

      {/* Modern Oak + Steel Studio Desk */}
      <group position={[0, 0, 0.48]}>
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

        <mesh position={[0, 0.52, 0.24]} castShadow>
          <boxGeometry args={[1.38, 0.08, 0.08]} />
          <meshStandardMaterial color="#475569" roughness={0.6} />
        </mesh>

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

        {/* Under-Desk Rolling Drawer Pedestal tucked cleanly inside right leg */}
        <RoundedBox
          args={[0.34, 0.48, 0.5]}
          radius={0.03}
          smoothness={2}
          position={[0.54, 0.28, 0.02]}
          castShadow
        >
          <meshStandardMaterial color="#f8fafc" roughness={0.55} />
        </RoundedBox>
        {[0.4, 0.24].map((y, idx) => (
          <mesh key={idx} position={[0.54, y, 0.276]}>
            <boxGeometry args={[0.13, 0.018, 0.018]} />
            <meshStandardMaterial color="#94a3b8" metalness={0.5} roughness={0.35} />
          </mesh>
        ))}

        <WorkstationComputer
          state={session.state}
          stateColor={stateColor}
          accentColor={accent}
          screenBoost={screenBoost}
        />
      </group>

      {/* Rolling Ergonomic Office Chair */}
      <group position={[0, 0, -0.18]}>
        <RoundedBox
          args={[0.52, 0.08, 0.48]}
          radius={0.035}
          smoothness={4}
          position={[0, 0.36, 0]}
          castShadow
        >
          <meshStandardMaterial color="#334155" roughness={0.75} />
        </RoundedBox>
        <RoundedBox
          args={[0.46, 0.48, 0.075]}
          radius={0.035}
          smoothness={4}
          position={[0, 0.64, -0.21]}
          castShadow
        >
          <meshStandardMaterial color="#475569" roughness={0.7} />
        </RoundedBox>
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
        <mesh position={[0, 0.19, 0]}>
          <cylinderGeometry args={[0.034, 0.034, 0.32, 12]} />
          <meshStandardMaterial color="#64748b" metalness={0.6} roughness={0.3} />
        </mesh>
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
    </group>
  );
}

/**
 * Standby studio desk shown when the hub is running in real mode with zero active agents.
 */
export function EmptyDeskStation({
  position,
}: {
  position: [number, number, number];
}) {
  return (
    <DeskStation
      position={position}
      selected={false}
      screenBoost={0.6}
      onSelect={() => {}}
      session={{
        sessionId: "standby",
        hostId: "local",
        agentKind: "custom",
        displayName: "Standby",
        controlMode: "readonly",
        workspacePath: "~",
        state: "offline",
        startedAt: "",
        lastEventAt: "",
        metrics: { toolCalls: 0, errors: 0, activeSubagents: 0 },
        recentActivity: [],
      }}
    />
  );
}
