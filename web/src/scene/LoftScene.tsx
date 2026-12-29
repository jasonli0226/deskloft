import { useMemo } from "react";
import { ContactShadows, Grid, RoundedBox } from "@react-three/drei";
import { AgentAvatar } from "./AgentAvatar";
import { CameraRig } from "./CameraRig";
import { DeskStation, EmptyDeskStation } from "./DeskStation";
import type { LoftLayout, Vec3 } from "./layout.ts";
import { LIGHTING_PALETTES, type ResolvedTheme } from "./lightingTheme";
import {
  LOUNGE_ORIGIN,
  LOUNGE_SPOTS,
  LoftArchitecture,
  LoungeArea,
} from "./OfficeProps";
import { SubagentPod } from "./SubagentPod";
import type { AgentSession } from "../types";

interface LoftSceneProps {
  sessions: AgentSession[];
  layout: LoftLayout;
  selectedSessionId: string | null;
  onSelectSession: (sessionId: string | null) => void;
  theme: ResolvedTheme;
  showOffline: boolean;
  cameraFocusNonce: number;
  cameraResetNonce: number;
}

export function LoftScene({
  sessions,
  layout,
  selectedSessionId,
  onSelectSession,
  theme,
  showOffline,
  cameraFocusNonce,
  cameraResetNonce,
}: LoftSceneProps) {
  const palette = LIGHTING_PALETTES[theme];

  // Assign idle primary sessions in order so the first two idle buddies sit on the sofa cushions
  const idleOrder = useMemo(() => {
    const map = new Map<string, number>();
    let counter = 0;
    for (const desk of layout.primaryDesks) {
      if (desk.session.state === "idle") {
        map.set(desk.session.sessionId, counter++);
      }
    }
    return map;
  }, [layout.primaryDesks]);

  // Resolve 3D world point of currently selected session (desk, lounge sofa, or sub-agent pod)
  const focusTarget = useMemo<Vec3 | null>(() => {
    if (!selectedSessionId) return null;

    const primaryIdx = layout.primaryDesks.findIndex(
      (d) => d.session.sessionId === selectedSessionId
    );
    if (primaryIdx !== -1) {
      const desk = layout.primaryDesks[primaryIdx];
      if (desk.session.state === "idle") {
        const spotIndex = idleOrder.get(desk.session.sessionId) ?? primaryIdx;
        return LOUNGE_SPOTS[spotIndex % LOUNGE_SPOTS.length].position;
      }
      return desk.position;
    }

    const pod = layout.subagentPods.find(
      (p) => p.session.sessionId === selectedSessionId
    );
    return pod ? pod.podPosition : null;
  }, [selectedSessionId, layout, idleOrder]);

  const visibleSessions = useMemo(
    () => (showOffline ? sessions : sessions.filter((s) => s.state !== "offline")),
    [sessions, showOffline]
  );

  return (
    <>
      <color attach="background" args={[palette.bgColor]} />
      <fog attach="fog" args={[palette.bgColor, 24, 48]} />

      <ambientLight color={palette.ambientColor} intensity={palette.ambientIntensity} />
      <hemisphereLight
        args={[palette.hemiSky, palette.hemiGround, palette.hemiIntensity]}
      />
      <directionalLight
        position={palette.sunPosition}
        intensity={palette.sunIntensity}
        color={palette.sunColor}
        castShadow
        shadow-mapSize-width={1024}
        shadow-mapSize-height={1024}
        shadow-camera-near={1}
        shadow-camera-far={34}
        shadow-camera-left={-11}
        shadow-camera-right={11}
        shadow-camera-top={11}
        shadow-camera-bottom={-11}
      />
      <directionalLight
        position={[8, 7, 5]}
        intensity={palette.fillIntensity}
        color={palette.fillColor}
      />

      {theme === "evening" && (
        <pointLight
          position={[-1.4, 3.6, 0.3]}
          color="#ffdca8"
          intensity={6.5}
          distance={13}
          decay={1.5}
        />
      )}

      {/* Architectural Loft Floor */}
      <mesh
        rotation={[-Math.PI / 2, 0, 0]}
        position={[0, 0, 0]}
        receiveShadow
        onClick={() => onSelectSession(null)}
      >
        <planeGeometry args={[16.2, 11.4]} />
        <meshStandardMaterial color={palette.floorColor} roughness={0.78} />
      </mesh>

      <Grid
        position={[0, 0.004, 0]}
        args={[16.2, 11.4]}
        cellSize={0.9}
        cellThickness={0.5}
        cellColor={palette.gridCell}
        sectionSize={3.6}
        sectionThickness={0.9}
        sectionColor={palette.gridSection}
        fadeDistance={26}
      />

      {/* Soft Area Rug under the Workstation Pod */}
      <RoundedBox
        args={[7.5, 0.016, 7.0]}
        radius={0.02}
        smoothness={2}
        position={[-1.5, 0.008, 0.1]}
        receiveShadow
      >
        <meshStandardMaterial color={palette.rugColor} roughness={0.95} />
      </RoundedBox>

      <ContactShadows
        position={[0, 0.01, 0]}
        opacity={palette.contactShadowOpacity}
        scale={18}
        blur={2.0}
        far={4.5}
      />

      {/* L-Shaped Office Architecture */}
      <LoftArchitecture sessions={visibleSessions} theme={theme} />

      {/* Right-Side Pantry & Lounge Zone */}
      <LoungeArea position={LOUNGE_ORIGIN} theme={theme} />

      {/* Standby Empty Desks when no live agents are running */}
      {layout.emptyDeskPositions.map((pos, idx) => (
        <EmptyDeskStation key={`standby-${idx}`} position={pos} />
      ))}

      {/* Primary Agent Desks + Independent Walking Chibi Buddies */}
      {layout.primaryDesks.map((desk, idx) => {
        const spotIndex = idleOrder.get(desk.session.sessionId) ?? idx;
        const loungeSpot = LOUNGE_SPOTS[spotIndex % LOUNGE_SPOTS.length];
        return (
          <group key={desk.session.sessionId}>
            <DeskStation
              session={desk.session}
              position={desk.position}
              selected={desk.session.sessionId === selectedSessionId}
              screenBoost={palette.screenBoost}
              onSelect={() => onSelectSession(desk.session.sessionId)}
            />
            <AgentAvatar
              session={desk.session}
              deskPosition={desk.position}
              loungeSpot={loungeSpot}
              onSelect={() => onSelectSession(desk.session.sessionId)}
            />
          </group>
        );
      })}

      {/* Compact Sub-Agent Hot-Desk Pods linked by glowing tether arcs */}
      {layout.subagentPods.map((pod) => (
        <SubagentPod
          key={pod.session.sessionId}
          session={pod.session}
          parentPosition={pod.parentPosition}
          podPosition={pod.podPosition}
          selected={pod.session.sessionId === selectedSessionId}
          screenBoost={palette.screenBoost}
          onSelect={() => onSelectSession(pod.session.sessionId)}
        />
      ))}

      <CameraRig
        focusTarget={focusTarget}
        focusNonce={cameraFocusNonce}
        resetNonce={cameraResetNonce}
      />
    </>
  );
}
