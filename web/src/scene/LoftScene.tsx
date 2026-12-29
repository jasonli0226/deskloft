import { ContactShadows, Grid, OrbitControls, RoundedBox } from "@react-three/drei";
import { AgentAvatar, type LoungeSpot } from "./AgentAvatar";
import { DeskStation } from "./DeskStation";
import { LoftArchitecture, LoungeArea } from "./OfficeProps";
import type { AgentSession } from "../types";

interface LoftSceneProps {
  sessions: AgentSession[];
  selectedSessionId: string | null;
  onSelectSession: (sessionId: string | null) => void;
}

function deskPositionForIndex(index: number): [number, number, number] {
  const cols = 2;
  const col = index % cols;
  const row = Math.floor(index / cols);
  // Subtle horizontal stagger prevents front pills from overlapping back desks
  const staggerX = row % 2 === 1 ? 0.35 : 0;
  const x = (col - 0.5) * 3.55 - 1.65 + staggerX;
  const z = (row - 0.5) * 3.45 - 0.1;
  return [x, 0, z];
}

// Lounge coordinates anchored to LoungeArea at [3.85, 0, -0.1]
const LOUNGE_SPOTS: LoungeSpot[] = [
  // Left sofa cushion (facing desks & camera at -1.02 rad)
  { position: [4.26, 0.06, 1.38], rotationY: -1.02, seated: true },
  // Right sofa cushion
  { position: [4.62, 0.06, 0.78], rotationY: -1.02, seated: true },
  // Standing by espresso machine on the coffee bar
  { position: [3.62, 0, -0.98], rotationY: -0.35, seated: false },
  // Chilling beside the round coffee table
  { position: [3.15, 0, 0.35], rotationY: 0.75, seated: false },
];

export function LoftScene({
  sessions,
  selectedSessionId,
  onSelectSession,
}: LoftSceneProps) {
  return (
    <>
      <color attach="background" args={["#d8e6f3"]} />
      <fog attach="fog" args={["#d8e6f3", 24, 48]} />

      <ambientLight intensity={0.82} />
      <hemisphereLight args={["#ffffff", "#d6c5b3", 0.88]} />
      <directionalLight
        position={[-6, 11, 7]}
        intensity={1.35}
        color="#fff8eb"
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
      <directionalLight position={[8, 7, 5]} intensity={0.45} color="#dbeafe" />

      {/* Warm Light-Oak Architectural Loft Floor */}
      <mesh
        rotation={[-Math.PI / 2, 0, 0]}
        position={[0, 0, 0]}
        receiveShadow
        onClick={() => onSelectSession(null)}
      >
        <planeGeometry args={[16.2, 11.4]} />
        <meshStandardMaterial color="#f1ebe3" roughness={0.78} />
      </mesh>

      <Grid
        position={[0, 0.004, 0]}
        args={[16.2, 11.4]}
        cellSize={0.9}
        cellThickness={0.5}
        cellColor="#ded4c8"
        sectionSize={3.6}
        sectionThickness={0.9}
        sectionColor="#cfc2b3"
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
        <meshStandardMaterial color="#e2e8f0" roughness={0.95} />
      </RoundedBox>

      <ContactShadows
        position={[0, 0.01, 0]}
        opacity={0.3}
        scale={18}
        blur={2.0}
        far={4.5}
      />

      {/* L-Shaped Office Architecture, Sky Windows, Live Telemetry Wall, Whiteboard, Server Rack, Bookshelf */}
      <LoftArchitecture sessions={sessions} />

      {/* Right-Side Pantry & Cozy Lounge Zone (framed inside default view) */}
      <LoungeArea position={[3.85, 0, -0.1]} />

      {/* Agent Desks + Independent Walking Chibi Buddies */}
      {sessions.map((session, idx) => {
        const deskPos = deskPositionForIndex(idx);
        const loungeSpot = LOUNGE_SPOTS[idx % LOUNGE_SPOTS.length];
        return (
          <group key={session.sessionId}>
            <DeskStation
              session={session}
              position={deskPos}
              selected={session.sessionId === selectedSessionId}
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
