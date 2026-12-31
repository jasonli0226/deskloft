import { useMemo } from "react";
import { Line, RoundedBox } from "@react-three/drei";
import * as THREE from "three";
import { AGENT_ACCENT, STATE_COLOR, type AgentSession } from "../types";
import { AgentAvatar } from "./AgentAvatar";
import type { Vec3 } from "./room.ts";

interface SubagentPodProps {
  session: AgentSession;
  parentSessionId: string;
  parentPosition: Vec3;
  podPosition: Vec3;
  selected: boolean;
  screenBoost: number;
  crowded: boolean;
  onSelect: () => void;
}

export function SubagentPod({
  session,
  parentSessionId,
  parentPosition,
  podPosition,
  selected,
  screenBoost,
  crowded,
  onSelect,
}: SubagentPodProps) {
  const accent = AGENT_ACCENT[session.agentKind];
  const stateColor = STATE_COLOR[session.state];
  const isActive = session.state !== "offline" && session.state !== "idle";

  const tetherPoints = useMemo(() => {
    const start = new THREE.Vector3(parentPosition[0], 0.14, parentPosition[2] + 0.2);
    const end = new THREE.Vector3(podPosition[0], 0.14, podPosition[2] + 0.18);
    const mid = start.clone().lerp(end, 0.5);
    mid.y = 0.42;
    const curve = new THREE.QuadraticBezierCurve3(start, mid, end);
    return curve.getPoints(18);
  }, [parentPosition, podPosition]);

  const staticLoungeSpot = useMemo(
    () => ({
      position: [podPosition[0], 0, podPosition[2] - 0.12] as Vec3,
      rotationY: 0,
      seated: true,
    }),
    [podPosition]
  );

  return (
    <group>
      {/* Glowing Parent -> Subagent Tether Arc */}
      <Line
        points={tetherPoints}
        color={accent}
        lineWidth={2}
        dashed
        dashScale={6}
        dashSize={0.35}
        gapSize={0.22}
        transparent
        opacity={0.75}
      />

      {/* Compact Swarm Hot-Desk Pod */}
      <group
        position={podPosition}
        onClick={(e) => {
          e.stopPropagation();
          onSelect();
        }}
      >
        {selected && (
          <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.018, 0.12]}>
            <ringGeometry args={[0.72, 0.84, 32]} />
            <meshBasicMaterial color={accent} />
          </mesh>
        )}

        {/* Compact Round Side Desk */}
        <group position={[0, 0, 0.32]}>
          <mesh position={[0, 0.49, 0]} castShadow receiveShadow>
            <cylinderGeometry args={[0.35, 0.35, 0.055, 24]} />
            <meshStandardMaterial color="#e6ccb2" roughness={0.58} />
          </mesh>
          <mesh position={[0, 0.245, 0]} castShadow>
            <cylinderGeometry args={[0.04, 0.09, 0.49, 12]} />
            <meshStandardMaterial color="#475569" metalness={0.45} roughness={0.4} />
          </mesh>

          {/* Compact Open Laptop facing the sub-agent */}
          <group position={[0, 0.52, 0.02]}>
            <RoundedBox args={[0.34, 0.016, 0.24]} radius={0.006} smoothness={2} castShadow>
              <meshStandardMaterial color="#e2e8f0" metalness={0.55} roughness={0.28} />
            </RoundedBox>
            <group position={[0, 0.012, 0.115]} rotation={[0.25, 0, 0]}>
              <RoundedBox args={[0.34, 0.22, 0.014]} radius={0.006} smoothness={2} position={[0, 0.11, 0]} castShadow>
                <meshStandardMaterial color="#e2e8f0" metalness={0.55} roughness={0.28} />
              </RoundedBox>
              <mesh position={[0, 0.11, -0.0085]} rotation={[0, Math.PI, 0]}>
                <planeGeometry args={[0.3, 0.18]} />
                <meshStandardMaterial
                  color="#0f172a"
                  emissive={stateColor}
                  emissiveIntensity={(isActive ? 0.9 : 0.16) * screenBoost}
                />
              </mesh>
            </group>
          </group>
        </group>

        {/* Compact Helper Stool */}
        <mesh position={[0, 0.28, -0.17]} castShadow>
          <cylinderGeometry args={[0.19, 0.17, 0.06, 18]} />
          <meshStandardMaterial color="#334155" roughness={0.75} />
        </mesh>
        <mesh position={[0, 0.14, -0.17]}>
          <cylinderGeometry args={[0.028, 0.08, 0.28, 10]} />
          <meshStandardMaterial color="#64748b" metalness={0.5} roughness={0.35} />
        </mesh>
      </group>

      {/* Scaled-Down Cute Sub-Agent Helper Buddy */}
      <AgentAvatar
        session={session}
        deskSessionId={parentSessionId}
        deskPosition={podPosition}
        loungeSpot={staticLoungeSpot}
        scale={0.78}
        selected={selected}
        crowded={crowded}
        onSelect={onSelect}
      />
    </group>
  );
}
