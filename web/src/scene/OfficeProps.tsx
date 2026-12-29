import { useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { RoundedBox } from "@react-three/drei";
import * as THREE from "three";

function createWallBoardTexture(activeCount: number, totalCount: number): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 640;
  canvas.height = 240;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    ctx.fillStyle = "#0f172a";
    ctx.fillRect(0, 0, 640, 240);

    // Subtle dashboard grid
    ctx.strokeStyle = "rgba(56, 189, 248, 0.12)";
    ctx.lineWidth = 1;
    for (let x = 32; x < 640; x += 32) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, 240);
      ctx.stroke();
    }

    // Header bar
    ctx.fillStyle = "#1e293b";
    ctx.fillRect(0, 0, 640, 44);
    ctx.fillStyle = "#38bdf8";
    ctx.font = "700 20px Inter, system-ui, sans-serif";
    ctx.fillText("DESKLOFT // LIVE LAB TELEMETRY", 22, 29);

    // KPI Cards
    const cards = [
      { label: "ACTIVE AGENTS", val: `${activeCount} / ${totalCount}`, color: "#22d39b" },
      { label: "HOSTS ONLINE", val: "2 LAN", color: "#38bdf8" },
      { label: "CLUSTER STATUS", val: "HEALTHY", color: "#a855f7" },
    ];
    cards.forEach((c, idx) => {
      const x = 22 + idx * 202;
      ctx.fillStyle = "#162235";
      ctx.strokeStyle = "rgba(148, 163, 184, 0.25)";
      ctx.lineWidth = 2;
      ctx.fillRect(x, 62, 188, 86);
      ctx.strokeRect(x, 62, 188, 86);

      ctx.fillStyle = "#94a3b8";
      ctx.font = "600 12px Inter, system-ui, sans-serif";
      ctx.fillText(c.label, x + 14, 86);

      ctx.fillStyle = c.color;
      ctx.font = "700 28px Inter, system-ui, sans-serif";
      ctx.fillText(c.val, x + 14, 126);
    });

    // Activity Sparkline Bars at bottom
    const barColors = ["#32b8ff", "#22d39b", "#ff5f45", "#a855f7"];
    for (let i = 0; i < 24; i++) {
      const h = 16 + ((i * 19 + 11) % 44);
      ctx.fillStyle = barColors[i % barColors.length];
      ctx.fillRect(24 + i * 25, 220 - h, 16, h);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createWhiteboardTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 420;
  canvas.height = 240;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, 420, 240);

    // Title
    ctx.fillStyle = "#334155";
    ctx.font = "700 18px Inter, system-ui, sans-serif";
    ctx.fillText("SPRINT BOARD", 22, 34);

    // Column dividers
    ctx.strokeStyle = "#cbd5e1";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(145, 48);
    ctx.lineTo(145, 218);
    ctx.moveTo(280, 48);
    ctx.lineTo(280, 218);
    ctx.stroke();

    // Sticky notes across columns
    const notes = [
      { x: 24, y: 62, c: "#fde047" },
      { x: 80, y: 68, c: "#fca5a5" },
      { x: 28, y: 128, c: "#93c5fd" },
      { x: 162, y: 64, c: "#86efac" },
      { x: 218, y: 74, c: "#fde047" },
      { x: 170, y: 132, c: "#d8b4fe" },
      { x: 298, y: 64, c: "#86efac" },
      { x: 352, y: 70, c: "#93c5fd" },
      { x: 302, y: 130, c: "#86efac" },
    ];
    notes.forEach((n) => {
      ctx.fillStyle = "rgba(15,23,42,0.12)";
      ctx.fillRect(n.x + 3, n.y + 4, 44, 42);
      ctx.fillStyle = n.c;
      ctx.fillRect(n.x, n.y, 44, 42);
    });
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export function PottedPlant({
  position,
  scale = 1,
}: {
  position: [number, number, number];
  scale?: number;
}) {
  return (
    <group position={position} scale={scale}>
      {/* Terracotta / Ceramic Planter */}
      <mesh position={[0, 0.24, 0]} castShadow>
        <cylinderGeometry args={[0.22, 0.16, 0.48, 16]} />
        <meshStandardMaterial color="#e07a5f" roughness={0.7} />
      </mesh>
      <mesh position={[0, 0.46, 0]}>
        <cylinderGeometry args={[0.2, 0.2, 0.04, 16]} />
        <meshStandardMaterial color="#5c4033" roughness={0.95} />
      </mesh>
      {/* Stem + Layered Leaf Clusters */}
      <mesh position={[0, 0.64, 0]} castShadow>
        <cylinderGeometry args={[0.025, 0.032, 0.36, 8]} />
        <meshStandardMaterial color="#4d7c0f" roughness={0.8} />
      </mesh>
      {[
        [0, 0.96, 0, 0.25, "#22c55e"],
        [-0.18, 0.82, 0.12, 0.2, "#16a34a"],
        [0.19, 0.84, -0.08, 0.21, "#15803d"],
        [0.08, 0.78, 0.18, 0.18, "#4ade80"],
        [-0.12, 0.86, -0.15, 0.19, "#22c55e"],
      ].map(([x, y, z, r, c], idx) => (
        <mesh
          key={idx}
          position={[x as number, y as number, z as number]}
          scale={[1.1, 0.85, 1.1]}
          castShadow
        >
          <sphereGeometry args={[r as number, 14, 12]} />
          <meshStandardMaterial color={c as string} roughness={0.68} />
        </mesh>
      ))}
    </group>
  );
}

export function ServerRack({ position }: { position: [number, number, number] }) {
  const ledRefs = useRef<(THREE.MeshStandardMaterial | null)[]>([]);

  useFrame(({ clock }) => {
    const t = clock.getElapsedTime();
    ledRefs.current.forEach((mat, i) => {
      if (!mat) return;
      mat.emissiveIntensity = 0.6 + Math.max(0, Math.sin(t * (3 + i * 1.1) + i * 2.1)) * 1.5;
    });
  });

  return (
    <group position={position}>
      {/* Main Cabinet */}
      <RoundedBox args={[0.92, 2.05, 0.72]} radius={0.05} smoothness={3} position={[0, 1.025, 0]} castShadow receiveShadow>
        <meshStandardMaterial color="#1e293b" roughness={0.5} metalness={0.3} />
      </RoundedBox>
      {/* Server Blade Units with Blinking LEDs */}
      {[0.32, 0.68, 1.04, 1.4, 1.72].map((y, idx) => (
        <group key={idx} position={[0, y, 0.365]}>
          <mesh>
            <boxGeometry args={[0.78, 0.24, 0.02]} />
            <meshStandardMaterial color="#0f172a" roughness={0.4} />
          </mesh>
          {/* Vent grille */}
          <mesh position={[-0.14, 0, 0.015]}>
            <boxGeometry args={[0.42, 0.08, 0.008]} />
            <meshStandardMaterial color="#334155" roughness={0.6} />
          </mesh>
          {/* Blinking Status LED */}
          <mesh position={[0.26, 0, 0.018]}>
            <sphereGeometry args={[0.028, 10, 10]} />
            <meshStandardMaterial
              ref={(el) => {
                ledRefs.current[idx] = el;
              }}
              color={idx === 2 ? "#38bdf8" : "#22d39b"}
              emissive={idx === 2 ? "#38bdf8" : "#22d39b"}
              emissiveIntensity={1.2}
            />
          </mesh>
        </group>
      ))}
    </group>
  );
}

export function Bookshelf({ position }: { position: [number, number, number] }) {
  const bookColors = ["#ff5f45", "#32b8ff", "#fbbf24", "#22d39b", "#a855f7", "#f43f5e", "#0ea5e9"];
  return (
    <group position={position}>
      {/* Open-Front Oak Cabinet (back, sides, top, bottom — books clearly visible!) */}
      <mesh position={[0, 0.92, -0.19]} castShadow receiveShadow>
        <boxGeometry args={[1.32, 1.84, 0.04]} />
        <meshStandardMaterial color="#c6925e" roughness={0.75} />
      </mesh>
      <mesh position={[-0.64, 0.92, 0]} castShadow receiveShadow>
        <boxGeometry args={[0.05, 1.84, 0.42]} />
        <meshStandardMaterial color="#d4a373" roughness={0.7} />
      </mesh>
      <mesh position={[0.64, 0.92, 0]} castShadow receiveShadow>
        <boxGeometry args={[0.05, 1.84, 0.42]} />
        <meshStandardMaterial color="#d4a373" roughness={0.7} />
      </mesh>
      <mesh position={[0, 1.82, 0]} castShadow>
        <boxGeometry args={[1.34, 0.05, 0.44]} />
        <meshStandardMaterial color="#d4a373" roughness={0.7} />
      </mesh>
      <mesh position={[0, 0.04, 0]} castShadow>
        <boxGeometry args={[1.34, 0.08, 0.44]} />
        <meshStandardMaterial color="#d4a373" roughness={0.7} />
      </mesh>

      {/* Interior Shelves + Colorful Standing Books */}
      {[0.46, 0.92, 1.38].map((y, row) => (
        <group key={row}>
          <mesh position={[0, y, 0]} castShadow receiveShadow>
            <boxGeometry args={[1.24, 0.04, 0.38]} />
            <meshStandardMaterial color="#d4a373" roughness={0.7} />
          </mesh>
          {[0, 1, 2, 3, 4, 5].map((b) => {
            const h = 0.24 + ((b + row) % 3) * 0.045;
            return (
              <mesh
                key={b}
                position={[-0.46 + b * 0.145 + (row % 2) * 0.05, y + 0.02 + h / 2, 0.02]}
                rotation={[0, 0, b === 5 && row === 1 ? -0.22 : 0]}
                castShadow
              >
                <boxGeometry args={[0.09, h, 0.24]} />
                <meshStandardMaterial
                  color={bookColors[(b + row * 2) % bookColors.length]}
                  roughness={0.6}
                />
              </mesh>
            );
          })}
        </group>
      ))}
    </group>
  );
}

export function LoftArchitecture({
  activeCount,
  totalCount,
}: {
  activeCount: number;
  totalCount: number;
}) {
  const boardTex = useMemo(
    () => createWallBoardTexture(activeCount, totalCount),
    [activeCount, totalCount]
  );
  const whiteboardTex = useMemo(() => createWhiteboardTexture(), []);

  return (
    <group>
      {/* Back Architectural Wall */}
      <RoundedBox
        args={[16.2, 4.2, 0.28]}
        radius={0.05}
        smoothness={3}
        position={[0, 2.1, -5.6]}
        receiveShadow
      >
        <meshStandardMaterial color="#edf2f7" roughness={0.85} />
      </RoundedBox>

      {/* Warm Oak Baseboard Trim (Back Wall) */}
      <mesh position={[0, 0.12, -5.45]}>
        <boxGeometry args={[16.1, 0.24, 0.06]} />
        <meshStandardMaterial color="#d4a373" roughness={0.7} />
      </mesh>

      {/* Warm Wood Slat Accent Feature on Back Wall */}
      <group position={[0.4, 2.1, -5.44]}>
        {Array.from({ length: 14 }).map((_, i) => (
          <mesh key={i} position={[-2.6 + i * 0.4, 0, 0]} castShadow>
            <boxGeometry args={[0.14, 3.7, 0.07]} />
            <meshStandardMaterial color="#cfa072" roughness={0.72} />
          </mesh>
        ))}
      </group>

      {/* Live Telemetry Wall Display (Framed) */}
      <group position={[-1.4, 2.35, -5.38]}>
        <RoundedBox args={[4.4, 1.65, 0.1]} radius={0.05} smoothness={3} castShadow>
          <meshStandardMaterial color="#1e293b" roughness={0.4} />
        </RoundedBox>
        <mesh position={[0, 0, 0.056]}>
          <planeGeometry args={[4.18, 1.48]} />
          <meshStandardMaterial
            map={boardTex}
            emissiveMap={boardTex}
            emissive="#ffffff"
            emissiveIntensity={0.45}
            roughness={0.3}
          />
        </mesh>
      </group>

      {/* Sticky-Note Sprint Whiteboard (Right Back Wall) */}
      <group position={[3.35, 2.25, -5.38]}>
        <RoundedBox args={[2.65, 1.55, 0.07]} radius={0.04} smoothness={2} castShadow>
          <meshStandardMaterial color="#cbd5e1" metalness={0.3} roughness={0.4} />
        </RoundedBox>
        <mesh position={[0, 0, 0.04]}>
          <planeGeometry args={[2.5, 1.4]} />
          <meshStandardMaterial map={whiteboardTex} roughness={0.35} />
        </mesh>
        {/* Marker Tray */}
        <mesh position={[0, -0.78, 0.09]} castShadow>
          <boxGeometry args={[1.4, 0.05, 0.1]} />
          <meshStandardMaterial color="#94a3b8" roughness={0.4} />
        </mesh>
      </group>

      {/* Left Architectural Wall with Large Daylight Loft Windows */}
      <group position={[-7.95, 0, 0]}>
        {/* Lower Wall Dado */}
        <mesh position={[0, 0.65, 0]} receiveShadow>
          <boxGeometry args={[0.28, 1.3, 11.4]} />
          <meshStandardMaterial color="#e8eef5" roughness={0.85} />
        </mesh>
        {/* Upper Wall Header */}
        <mesh position={[0, 3.85, 0]} receiveShadow>
          <boxGeometry args={[0.28, 0.7, 11.4]} />
          <meshStandardMaterial color="#e8eef5" roughness={0.85} />
        </mesh>
        {/* Left/Right Wall Pillars */}
        <mesh position={[0, 2.1, -4.7]} receiveShadow>
          <boxGeometry args={[0.28, 4.2, 2.0]} />
          <meshStandardMaterial color="#e8eef5" roughness={0.85} />
        </mesh>
        <mesh position={[0, 2.1, 4.7]} receiveShadow>
          <boxGeometry args={[0.28, 4.2, 2.0]} />
          <meshStandardMaterial color="#e8eef5" roughness={0.85} />
        </mesh>

        {/* Glowing Sky Window Panes + Dark Aluminum Mullions */}
        <mesh position={[0.02, 2.4, 0]} rotation={[0, Math.PI / 2, 0]}>
          <planeGeometry args={[7.4, 2.25]} />
          <meshBasicMaterial color="#bae6fd" />
        </mesh>
        {/* Mullions */}
        {[-3.7, -1.85, 0, 1.85, 3.7].map((z, idx) => (
          <mesh key={idx} position={[0.1, 2.4, z]}>
            <boxGeometry args={[0.12, 2.28, 0.08]} />
            <meshStandardMaterial color="#334155" roughness={0.4} />
          </mesh>
        ))}
        <mesh position={[0.1, 2.4, 0]}>
          <boxGeometry args={[0.12, 0.08, 7.48]} />
          <meshStandardMaterial color="#334155" roughness={0.4} />
        </mesh>
        {/* Warm Oak Window Sill */}
        <RoundedBox args={[0.42, 0.08, 7.7]} radius={0.02} smoothness={2} position={[0.14, 1.32, 0]} castShadow>
          <meshStandardMaterial color="#d4a373" roughness={0.65} />
        </RoundedBox>
        {/* Baseboard */}
        <mesh position={[0.16, 0.12, 0]}>
          <boxGeometry args={[0.06, 0.24, 11.2]} />
          <meshStandardMaterial color="#d4a373" roughness={0.7} />
        </mesh>
      </group>

      {/* Back-Left Tech Corner: AI Server Rack + Bookshelf + Plant */}
      <ServerRack position={[-6.7, 0, -4.7]} />
      <Bookshelf position={[-5.1, 0, -4.95]} />
      <PottedPlant position={[-6.9, 0, -2.5]} scale={1.15} />
    </group>
  );
}

export function LoungeArea({ position }: { position: [number, number, number] }) {
  return (
    <group position={position}>
      {/* Cozy Woven Lounge Rug */}
      <RoundedBox args={[3.4, 0.02, 4.4]} radius={0.01} smoothness={2} position={[0.2, 0.01, 0.3]} receiveShadow>
        <meshStandardMaterial color="#cbd5e1" roughness={0.95} />
      </RoundedBox>

      {/* Pantry / Coffee Bar Counter */}
      <group position={[0.2, 0, -1.7]}>
        <RoundedBox args={[2.3, 0.92, 0.78]} radius={0.05} smoothness={3} position={[0, 0.46, 0]} castShadow receiveShadow>
          <meshStandardMaterial color="#f8fafc" roughness={0.6} />
        </RoundedBox>
        {/* Warm Oak Countertop */}
        <RoundedBox args={[2.38, 0.06, 0.84]} radius={0.02} smoothness={2} position={[0, 0.95, 0]} castShadow>
          <meshStandardMaterial color="#d4a373" roughness={0.65} />
        </RoundedBox>
        {/* Detailed Retro Espresso Machine */}
        <group position={[-0.45, 0.98, 0]}>
          {/* Silver Drip Tray Base */}
          <RoundedBox args={[0.48, 0.06, 0.42]} radius={0.015} smoothness={2} position={[0, 0.03, 0.03]} castShadow>
            <meshStandardMaterial color="#cbd5e1" metalness={0.65} roughness={0.28} />
          </RoundedBox>
          {/* Main Colored Back Housing */}
          <RoundedBox args={[0.46, 0.36, 0.22]} radius={0.04} smoothness={3} position={[0, 0.24, -0.07]} castShadow>
            <meshStandardMaterial color="#0ea5e9" roughness={0.32} metalness={0.15} />
          </RoundedBox>
          {/* Top Overhang Brew Head */}
          <RoundedBox args={[0.46, 0.11, 0.38]} radius={0.04} smoothness={3} position={[0, 0.39, 0.01]} castShadow>
            <meshStandardMaterial color="#0284c7" roughness={0.3} metalness={0.2} />
          </RoundedBox>
          {/* Grouphead / Spout + Pressure Gauge */}
          <mesh position={[0, 0.31, 0.1]}>
            <cylinderGeometry args={[0.055, 0.045, 0.06, 12]} />
            <meshStandardMaterial color="#475569" metalness={0.7} roughness={0.3} />
          </mesh>
          <mesh position={[0.12, 0.39, 0.205]}>
            <circleGeometry args={[0.032, 16]} />
            <meshStandardMaterial color="#f8fafc" roughness={0.3} />
          </mesh>
          {/* Espresso Cup Brewing Underneath */}
          <mesh position={[0, 0.11, 0.1]} castShadow>
            <cylinderGeometry args={[0.042, 0.034, 0.09, 14]} />
            <meshStandardMaterial color="#ffffff" roughness={0.35} />
          </mesh>
        </group>
        {/* Stacked Coffee Cups */}
        <mesh position={[0.25, 1.04, 0.05]} castShadow>
          <cylinderGeometry args={[0.055, 0.048, 0.12, 14]} />
          <meshStandardMaterial color="#ffffff" roughness={0.35} />
        </mesh>
        <mesh position={[0.42, 1.04, -0.04]} castShadow>
          <cylinderGeometry args={[0.055, 0.048, 0.12, 14]} />
          <meshStandardMaterial color="#fde047" roughness={0.35} />
        </mesh>
      </group>

      {/* Modern Cushioned Lounge Sofa facing inward toward office & camera */}
      <group position={[0.65, 0, 1.25]} rotation={[0, -Math.PI * 0.72, 0]}>
        {/* Sofa Base */}
        <RoundedBox args={[2.2, 0.38, 0.9]} radius={0.1} smoothness={4} position={[0, 0.28, 0]} castShadow receiveShadow>
          <meshStandardMaterial color="#64748b" roughness={0.85} />
        </RoundedBox>
        {/* Backrest */}
        <RoundedBox args={[2.2, 0.56, 0.24]} radius={0.1} smoothness={4} position={[0, 0.64, 0.34]} castShadow>
          <meshStandardMaterial color="#64748b" roughness={0.85} />
        </RoundedBox>
        {/* Armrests */}
        <RoundedBox args={[0.24, 0.44, 0.9]} radius={0.08} smoothness={3} position={[-0.98, 0.46, 0]} castShadow>
          <meshStandardMaterial color="#64748b" roughness={0.85} />
        </RoundedBox>
        <RoundedBox args={[0.24, 0.44, 0.9]} radius={0.08} smoothness={3} position={[0.98, 0.46, 0]} castShadow>
          <meshStandardMaterial color="#64748b" roughness={0.85} />
        </RoundedBox>
        {/* Colorful Throw Pillows */}
        <RoundedBox args={[0.34, 0.3, 0.12]} radius={0.06} smoothness={3} position={[-0.68, 0.58, 0.16]} rotation={[0.15, 0.2, 0.12]} castShadow>
          <meshStandardMaterial color="#ff5f45" roughness={0.8} />
        </RoundedBox>
        <RoundedBox args={[0.34, 0.3, 0.12]} radius={0.06} smoothness={3} position={[0.66, 0.58, 0.16]} rotation={[0.15, -0.2, -0.1]} castShadow>
          <meshStandardMaterial color="#32b8ff" roughness={0.8} />
        </RoundedBox>
      </group>

      {/* Round Oak Coffee Table */}
      <group position={[0.15, 0, 0.05]}>
        <mesh position={[0, 0.36, 0]} castShadow receiveShadow>
          <cylinderGeometry args={[0.48, 0.48, 0.05, 24]} />
          <meshStandardMaterial color="#d4a373" roughness={0.65} />
        </mesh>
        <mesh position={[0, 0.18, 0]} castShadow>
          <cylinderGeometry args={[0.05, 0.12, 0.36, 12]} />
          <meshStandardMaterial color="#334155" roughness={0.5} />
        </mesh>
      </group>

      {/* Corner Potted Plant */}
      <PottedPlant position={[1.55, 0, -1.7]} scale={1.1} />
    </group>
  );
}
