import { ContactShadows, Grid, OrbitControls, RoundedBox } from "@react-three/drei";
import { AgentAvatar } from "./AgentAvatar";
import { DeskStation } from "./DeskStation";
import { LIGHTING_PALETTES, type ResolvedTheme } from "./lightingTheme";
import {
  LOUNGE_ORIGIN,
  LOUNGE_SPOTS,
  LoftArchitecture,
  LoungeArea,
} from "./OfficeProps";
import type { AgentSession } from "../types";

interface LoftSceneProps {
  sessions: AgentSession[];
  selectedSessionId: string | null;
  onSelectSession: (sessionId: string | null) => void;
  theme: ResolvedTheme;
}

function deskPositionForIndex(index: number): [number, number, number] {
  const cols = 2;
  const col = index % cols;
  const row = Math.floor(index / cols);
  const staggerX = row % 2 === 1 ? 0.35 : 0;
  const x = (col - 0.5) * 3.55 - 1.65 + staggerX;
  const z = (row - 0.5) * 3.45 - 0.1;
  return [x, 0, z];
}

export function LoftScene({
  sessions,
  selectedSessionId,
  onSelectSession,
  theme,
}: LoftSceneProps) {
  const palette = LIGHTING_PALETTES[theme];

  const idleOrder = new Map<string, number>();
  let idleCounter = 0;
  for (const s of sessions) {
    if (s.state === "idle") {
      idleOrder.set(s.sessionId, idleCounter++);
    }
  }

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

      {/* Warm overhead work-zone pendant glow in Evening mode */}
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
      <LoftArchitecture sessions={sessions} theme={theme} />

      {/* Right-Side Pantry & Lounge Zone with Evening Floor Lamp */}
      <LoungeArea position={LOUNGE_ORIGIN} theme={theme} />

      {/* Agent Desks + Independent Walking Chibi Buddies */}
      {sessions.map((session, idx) => {
        const deskPos = deskPositionForIndex(idx);
        const spotIndex = idleOrder.get(session.sessionId) ?? idx;
        const loungeSpot = LOUNGE_SPOTS[spotIndex % LOUNGE_SPOTS.length];
        return (
          <group key={session.sessionId}>
            <DeskStation
              session={session}
              position={deskPos}
              selected={session.sessionId === selectedSessionId}
              screenBoost={palette.screenBoost}
              onSelect={() => onSelectSession(session.sessionId)}
            />
            <AgentAvatar
              session={session}
              deskPosition={deskPos}
              loungeSpot={loungeSpot}
              onSelect={() => onSelectSession(session.sessionId)}
            />
          </group>
        );
      })}

      <OrbitControls
        makeDefault
        enableDamping
        dampingFactor={0.08}
        minDistance={5}
        maxDistance={24}
        maxPolarAngle={Math.PI / 2.15}
        target={[0.25, 0.8, -0.25]}
      />
    </>
  );
}
