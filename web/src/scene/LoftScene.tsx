import { useMemo } from "react";
import { ContactShadows, Grid, RoundedBox } from "@react-three/drei";
import { useReducedMotion } from "../reducedMotion";
import { useLabStore } from "../store";
import { AgentAvatar } from "./AgentAvatar";
import { CameraRig } from "./CameraRig";
import { DeskLabel } from "./DeskLabel";
import { CROWDED_ABOVE } from "./deskLabelModel";
import { DeskStation, EmptyDeskStation } from "./DeskStation";
import { visibleSessions, type LoftLayout, type SubagentPlacement } from "./layout.ts";
import { FreezeScene } from "./FreezeScene";
import { LIGHTING_PALETTES, type ResolvedTheme } from "./lightingTheme";
import { LabelPlacer } from "./LabelPlacer";
import { LoungePoufs } from "./LoungePoufs";
import { LOUNGE_ORIGIN, LOUNGE_SPOTS } from "./loungeSpots";
import { LoftArchitecture, LoungeArea } from "./OfficeProps";
import { BASE_FLOOR, deskCapacity, roomGrowth, type Vec3 } from "./room.ts";
import { SubagentPod } from "./SubagentPod";
import { AGENT_ACCENT, STATE_COLOR, type AgentSession } from "../types";

/** Half the size of the area with shadows in the smallest room. */
const SHADOW_EXTENT = 11;
const SHADOW_MAP_SIZE = 1024;
const FOG_NEAR = 24;
const FOG_FAR = 48;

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

/** Pods of one desk stand so close that their full labels would cover each other. */
function hasSiblings(pod: SubagentPlacement, layout: LoftLayout): boolean {
  return layout.subagentPods.some(
    (other) => other !== pod && other.parentSessionId === pod.parentSessionId
  );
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
  const selectionKey = useLabStore((s) => s.selectionKey);
  const connectionLost = useLabStore((s) => s.lostAt !== null);

  // The room grows to the left and to the front, so its center moves by half of that.
  const { room } = layout;
  const { left, front } = roomGrowth(room);
  const floor = { width: BASE_FLOOR.width + left, depth: BASE_FLOOR.depth + front };
  const centerX = -left / 2;
  const centerZ = front / 2;
  const growth = Math.max(left, front);
  const shadowExtent = SHADOW_EXTENT + growth;
  const shadowMapSize = growth > 0 ? SHADOW_MAP_SIZE * 2 : SHADOW_MAP_SIZE;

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
        return LOUNGE_SPOTS[spotIndex].position;
      }
      return desk.position;
    }

    const pod = layout.subagentPods.find(
      (p) => p.session.sessionId === selectedSessionId
    );
    if (pod) return pod.podPosition;
    const deskOfHidden = layout.primaryDesks.find((d) =>
      d.withoutPod.some((s) => s.sessionId === selectedSessionId)
    );
    return deskOfHidden?.position ?? null;
  }, [selectedSessionId, layout, idleOrder]);

  const reducedMotion = useReducedMotion();
  const crowded = layout.primaryDesks.length > CROWDED_ABOVE;
  const shownSessions = useMemo(
    () => visibleSessions(sessions, showOffline),
    [sessions, showOffline]
  );

  return (
    <>
      <FreezeScene frozen={connectionLost || reducedMotion} />
      <color attach="background" args={[palette.bgColor]} />
      <fog attach="fog" args={[palette.bgColor, FOG_NEAR + 2 * growth, FOG_FAR + 3 * growth]} />

      <ambientLight color={palette.ambientColor} intensity={palette.ambientIntensity} />
      <hemisphereLight
        args={[palette.hemiSky, palette.hemiGround, palette.hemiIntensity]}
      />
      <directionalLight
        // Three.js only applies a new shadow map size to a new light.
        key={shadowMapSize}
        position={palette.sunPosition}
        intensity={palette.sunIntensity}
        color={palette.sunColor}
        castShadow
        shadow-mapSize-width={shadowMapSize}
        shadow-mapSize-height={shadowMapSize}
        shadow-camera-near={1}
        shadow-camera-far={34 + 2 * growth}
        shadow-camera-left={-shadowExtent}
        shadow-camera-right={shadowExtent}
        shadow-camera-top={shadowExtent}
        shadow-camera-bottom={-shadowExtent}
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
        position={[centerX, 0, centerZ]}
        receiveShadow
        onClick={() => onSelectSession(null)}
      >
        <planeGeometry args={[floor.width, floor.depth]} />
        <meshStandardMaterial color={palette.floorColor} roughness={0.78} />
      </mesh>

      <Grid
        position={[centerX, 0.004, centerZ]}
        args={[floor.width, floor.depth]}
        cellSize={0.9}
        cellThickness={0.5}
        cellColor={palette.gridCell}
        sectionSize={3.6}
        sectionThickness={0.9}
        sectionColor={palette.gridSection}
        fadeDistance={26 + 2 * growth}
      />

      {/* Soft Area Rug under the Workstation Pod */}
      <RoundedBox
        args={[7.5 + left, 0.016, 7.0 + front]}
        radius={0.02}
        smoothness={2}
        position={[-1.5 + centerX, 0.008, 0.1 + centerZ]}
        receiveShadow
      >
        <meshStandardMaterial color={palette.rugColor} roughness={0.95} />
      </RoundedBox>

      <ContactShadows
        position={[centerX, 0.01, centerZ]}
        opacity={palette.contactShadowOpacity}
        scale={18 + growth}
        blur={2.0}
        far={4.5}
      />

      {/* L-Shaped Office Architecture */}
      <LoftArchitecture sessions={shownSessions} room={room} theme={theme} />

      {/* Right-Side Pantry & Lounge Zone */}
      <LoungeArea position={LOUNGE_ORIGIN} theme={theme} />
      <LoungePoufs capacity={deskCapacity(room)} />

      {/* Standby Empty Desks when no live agents are running */}
      {layout.emptyDeskPositions.map((pos, idx) => (
        <EmptyDeskStation key={`standby-${idx}`} position={pos} />
      ))}

      <LabelPlacer>
        {/* Primary Agent Desks + Independent Walking Chibi Buddies */}
        {layout.primaryDesks.map((desk, idx) => {
          const spotIndex = idleOrder.get(desk.session.sessionId) ?? idx;
          const loungeSpot = LOUNGE_SPOTS[spotIndex];
          return (
            <group key={desk.key}>
              <DeskStation
                session={desk.session}
                position={desk.position}
                selected={desk.session.sessionId === selectedSessionId}
                screenBoost={palette.screenBoost}
                onSelect={() => onSelectSession(desk.session.sessionId)}
              />
              <AgentAvatar
                session={desk.session}
                deskSessionId={desk.session.sessionId}
                deskPosition={desk.position}
                loungeSpot={loungeSpot}
                seatIndex={spotIndex}
                selected={desk.session.sessionId === selectedSessionId}
                crowded={crowded}
                onSelect={() => onSelectSession(desk.session.sessionId)}
              />
              {desk.withoutPod.length > 0 && (
                <DeskLabel
                  id={`${desk.key}+`}
                  desk={desk.session.sessionId}
                  label={{
                    title: `+${desk.withoutPod.length} sub-agents`,
                    task: null,
                    status: null,
                    activity: null,
                  }}
                  accentColor={AGENT_ACCENT[desk.session.agentKind]}
                  stateColor={STATE_COLOR.idle}
                  position={[desk.position[0], 0.42, desk.position[2] + 0.95]}
                  onSelect={() => onSelectSession(desk.session.sessionId)}
                />
              )}
            </group>
          );
        })}

        {/* Compact Sub-Agent Hot-Desk Pods linked by glowing tether arcs */}
        {layout.subagentPods.map((pod) => (
          <SubagentPod
            key={pod.session.sessionId}
            session={pod.session}
            parentSessionId={pod.parentSessionId}
            parentPosition={pod.parentPosition}
            podPosition={pod.podPosition}
            selected={pod.session.sessionId === selectedSessionId}
            screenBoost={palette.screenBoost}
            crowded={crowded || hasSiblings(pod, layout)}
            onSelect={() => onSelectSession(pod.session.sessionId)}
          />
        ))}
      </LabelPlacer>

      <CameraRig
        room={room}
        selectionHasNoPlace={layout.withoutDesk.some((a) =>
          [a.session, ...a.subagents].some((s) => s.sessionId === selectedSessionId)
        )}
        selectionKey={selectionKey}
        focusTarget={focusTarget}
        focusNonce={cameraFocusNonce}
        resetNonce={cameraResetNonce}
      />
    </>
  );
}
