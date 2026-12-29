import { ContactShadows, Grid, OrbitControls, RoundedBox } from "@react-three/drei";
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
  const x = (col - 0.5) * 3.6 - 0.8;
  const z = (row - 0.5) * 3.3;
  return [x, 0, z];
}

export function LoftScene({
  sessions,
  selectedSessionId,
  onSelectSession,
}: LoftSceneProps) {
  return (
    <>
      {/* Clean Daylight Toy-Studio Sky Backdrop */}
      <color attach="background" args={["#dce8f5"]} />
      <fog attach="fog" args={["#dce8f5", 20, 42]} />

      {/* Bright Soft Studio Lighting */}
      <ambientLight intensity={0.9} />
      <hemisphereLight args={["#ffffff", "#cbd5e1", 0.9]} />
      <directionalLight
        position={[6, 12, 9]}
        intensity={1.35}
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
      <directionalLight position={[-8, 6, -4]} intensity={0.45} color="#bae6fd" />

      {/* Clean Bright Tiled Studio Floor (inspired by reference) */}
      <mesh
        rotation={[-Math.PI / 2, 0, 0]}
        position={[0, 0, 0]}
        receiveShadow
        onClick={() => onSelectSession(null)}
      >
        <planeGeometry args={[16, 12]} />
        <meshStandardMaterial color="#eef2f6" roughness={0.7} />
      </mesh>

      <Grid
        position={[0, 0.005, 0]}
        args={[16, 12]}
        cellSize={0.9}
        cellThickness={0.65}
        cellColor="#cbd5e1"
        sectionSize={3.6}
        sectionThickness={1.1}
        sectionColor="#94a3b8"
        fadeDistance={26}
      />

      <ContactShadows
        position={[0, 0.008, 0]}
        opacity={0.28}
        scale={16}
        blur={2.1}
        far={4}
      />

      {/* Soft Matte Studio Back Wall */}
      <RoundedBox
        args={[16, 3.8, 0.24]}
        radius={0.08}
        smoothness={4}
        position={[0, 1.9, -5.8]}
        receiveShadow
      >
        <meshStandardMaterial color="#e2e8f0" roughness={0.85} />
      </RoundedBox>

      {/* Studio Telemetry Wall Board */}
      <RoundedBox
        args={[4.6, 1.35, 0.08]}
        radius={0.06}
        smoothness={3}
        position={[-1.0, 2.25, -5.64]}
      >
        <meshStandardMaterial
          color="#1e293b"
          emissive="#38bdf8"
          emissiveIntensity={0.22}
          roughness={0.35}
        />
      </RoundedBox>

      {/* Cozy Lounge Nook (Right side of Loft) */}
      <group position={[4.8, 0, -1.2]}>
        {/* Coffee Bar */}
        <RoundedBox
          args={[2.2, 0.92, 0.72]}
          radius={0.06}
          smoothness={4}
          position={[0, 0.46, -1.3]}
          castShadow
          receiveShadow
        >
          <meshStandardMaterial color="#f8fafc" roughness={0.6} />
        </RoundedBox>
        {/* Cute Rounded Espresso Machine */}
        <RoundedBox
          args={[0.42, 0.42, 0.34]}
          radius={0.07}
          smoothness={4}
          position={[-0.45, 1.12, -1.3]}
          castShadow
        >
          <meshStandardMaterial color="#38bdf8" roughness={0.35} />
        </RoundedBox>
        {/* Cozy Pillowy Lounge Sofa */}
        <RoundedBox
          args={[2.1, 0.42, 0.86]}
          radius={0.12}
          smoothness={4}
          position={[0.1, 0.28, 1.3]}
          castShadow
          receiveShadow
        >
          <meshStandardMaterial color="#94a3b8" roughness={0.8} />
        </RoundedBox>
        <RoundedBox
          args={[2.1, 0.52, 0.24]}
          radius={0.1}
          smoothness={4}
          position={[0.1, 0.64, 1.62]}
          castShadow
        >
          <meshStandardMaterial color="#94a3b8" roughness={0.8} />
        </RoundedBox>
        {/* Soft Rounded Potted Plant */}
        <mesh position={[1.38, 0.26, -1.25]} castShadow>
          <cylinderGeometry args={[0.22, 0.17, 0.52, 16]} />
          <meshStandardMaterial color="#f97316" roughness={0.65} />
        </mesh>
        <mesh position={[1.38, 0.78, -1.25]} castShadow>
          <sphereGeometry args={[0.34, 20, 16]} />
          <meshStandardMaterial color="#22c55e" roughness={0.7} />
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
        target={[0.1, 0.7, 0.2]}
      />
    </>
  );
}
