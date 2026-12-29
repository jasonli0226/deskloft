import { OrbitControls, Grid } from "@react-three/drei";
import { DeskStation } from "./DeskStation";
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
  const x = (col - 0.5) * 3.4 - 0.9;
  const z = (row - 0.5) * 3.1;
  return [x, 0, z];
}

export function LoftScene({
  sessions,
  selectedSessionId,
  onSelectSession,
}: LoftSceneProps) {
  return (
    <>
      <color attach="background" args={["#0b1120"]} />
      <fog attach="fog" args={["#0b1120", 18, 36]} />

      {/* Studio & Loft Lighting */}
      <ambientLight intensity={0.95} />
      <hemisphereLight args={["#e0f2fe", "#334155", 0.85]} />
      <directionalLight
        position={[7, 12, 8]}
        intensity={1.65}
        castShadow
        shadow-mapSize-width={1024}
        shadow-mapSize-height={1024}
        shadow-camera-near={1}
        shadow-camera-far={30}
        shadow-camera-left={-10}
        shadow-camera-right={10}
        shadow-camera-top={10}
        shadow-camera-bottom={-10}
      />

      {/* Architectural Loft Floor */}
      <mesh
        rotation={[-Math.PI / 2, 0, 0]}
        position={[0, 0, 0]}
        receiveShadow
        onClick={() => onSelectSession(null)}
      >
        <planeGeometry args={[14, 11]} />
        <meshStandardMaterial color="#1e293b" roughness={0.82} />
      </mesh>

      <Grid
        position={[0, 0.005, 0]}
        args={[14, 11]}
        cellSize={1}
        cellThickness={0.5}
        cellColor="#26344d"
        sectionSize={4}
        sectionThickness={1}
        sectionColor="#334155"
        fadeDistance={24}
      />

      {/* Back Loft Wall & Glass Partition */}
      <mesh position={[0, 1.9, -5.5]} receiveShadow>
        <boxGeometry args={[14, 3.8, 0.18]} />
        <meshStandardMaterial color="#1e293b" roughness={0.9} />
      </mesh>

      {/* Telemetry Status Wall Panel */}
      <mesh position={[-1.2, 2.2, -5.36]}>
        <boxGeometry args={[4.6, 1.35, 0.06]} />
        <meshStandardMaterial
          color="#0f172a"
          emissive="#1d4ed8"
          emissiveIntensity={0.28}
        />
      </mesh>

      {/* Lounge Nook (Right side of Loft) */}
      <group position={[4.5, 0, -1.6]}>
        {/* Coffee Counter */}
        <mesh position={[0, 0.48, -1.2]} castShadow receiveShadow>
          <boxGeometry args={[2.2, 0.96, 0.72]} />
          <meshStandardMaterial color="#2b374b" roughness={0.75} />
        </mesh>
        {/* Espresso Machine */}
        <mesh position={[-0.45, 1.15, -1.2]} castShadow>
          <boxGeometry args={[0.38, 0.38, 0.32]} />
          <meshStandardMaterial color="#94a3b8" metalness={0.6} roughness={0.3} />
        </mesh>
        {/* Lounge Sofa */}
        <mesh position={[0.1, 0.32, 1.2]} castShadow receiveShadow>
          <boxGeometry args={[2.0, 0.4, 0.82]} />
          <meshStandardMaterial color="#334155" roughness={0.85} />
        </mesh>
        <mesh position={[0.1, 0.68, 1.54]} castShadow>
          <boxGeometry args={[2.0, 0.48, 0.16]} />
          <meshStandardMaterial color="#334155" roughness={0.85} />
        </mesh>
        {/* Low-Poly Plant */}
        <mesh position={[1.35, 0.25, -1.2]} castShadow>
          <cylinderGeometry args={[0.2, 0.16, 0.5, 8]} />
          <meshStandardMaterial color="#7c2d12" roughness={0.8} />
        </mesh>
        <mesh position={[1.35, 0.78, -1.2]} castShadow>
          <dodecahedronGeometry args={[0.36, 0]} />
          <meshStandardMaterial color="#15803d" roughness={0.85} />
        </mesh>
      </group>

      {/* Dynamic Agent Desks */}
      {sessions.map((session, idx) => (
        <DeskStation
          key={session.sessionId}
          session={session}
          position={deskPositionForIndex(idx)}
          selected={session.sessionId === selectedSessionId}
          onSelect={() => onSelectSession(session.sessionId)}
        />
      ))}

      <OrbitControls
        makeDefault
        enableDamping
        dampingFactor={0.08}
        minDistance={5}
        maxDistance={22}
        maxPolarAngle={Math.PI / 2.18}
        target={[0.2, 0.6, 0]}
      />
    </>
  );
}
