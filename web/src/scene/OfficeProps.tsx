import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { RoundedBox } from "@react-three/drei";
import * as THREE from "three";
import { AGENT_ACCENT, type AgentSession } from "../types";
import { LIGHTING_PALETTES, type ResolvedTheme } from "./lightingTheme";

function createSkyWindowTexture(theme: ResolvedTheme): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 256;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    if (theme === "day") {
      const grad = ctx.createLinearGradient(0, 0, 0, 256);
      grad.addColorStop(0, "#38bdf8");
      grad.addColorStop(0.65, "#bae6fd");
      grad.addColorStop(1, "#e0f2fe");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 512, 256);

      const drawCloud = (cx: number, cy: number, scale: number) => {
        ctx.fillStyle = "rgba(255, 255, 255, 0.92)";
        ctx.beginPath();
        ctx.arc(cx, cy, 24 * scale, 0, Math.PI * 2);
        ctx.arc(cx + 22 * scale, cy - 8 * scale, 28 * scale, 0, Math.PI * 2);
        ctx.arc(cx + 48 * scale, cy, 22 * scale, 0, Math.PI * 2);
        ctx.arc(cx + 24 * scale, cy + 8 * scale, 22 * scale, 0, Math.PI * 2);
        ctx.fill();
      };
      drawCloud(76, 78, 1.0);
      drawCloud(245, 58, 1.15);
      drawCloud(395, 102, 0.95);

      ctx.fillStyle = "rgba(148, 163, 184, 0.35)";
      [
        [20, 48, 44],
        [74, 34, 62],
        [118, 52, 38],
        [210, 40, 58],
        [262, 56, 42],
        [350, 38, 66],
        [404, 48, 48],
      ].forEach(([x, w, h]) => {
        ctx.fillRect(x, 256 - h, w, h);
      });
    } else {
      // Deep twilight / cozy late-night sky
      const grad = ctx.createLinearGradient(0, 0, 0, 256);
      grad.addColorStop(0, "#090f24");
      grad.addColorStop(0.6, "#172554");
      grad.addColorStop(1, "#312e81");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 512, 256);

      // Stars
      ctx.fillStyle = "#e0f2fe";
      [
        [42, 34, 2.2],
        [98, 62, 1.6],
        [148, 28, 2.0],
        [212, 48, 1.5],
        [278, 32, 2.4],
        [330, 74, 1.7],
        [412, 42, 2.1],
        [468, 68, 1.6],
        [184, 96, 1.4],
        [366, 36, 1.5],
      ].forEach(([x, y, r]) => {
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      });

      // Soft glowing crescent moon
      ctx.fillStyle = "#fef08a";
      ctx.shadowColor = "rgba(254, 240, 138, 0.75)";
      ctx.shadowBlur = 16;
      ctx.beginPath();
      ctx.arc(388, 72, 22, 0, Math.PI * 2);
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.fillStyle = "#172554";
      ctx.beginPath();
      ctx.arc(397, 66, 19, 0, Math.PI * 2);
      ctx.fill();

      // Night city skyline silhouette with warm lit office windows
      const buildings = [
        [16, 52, 54],
        [74, 38, 74],
        [118, 54, 48],
        [206, 44, 68],
        [258, 60, 52],
        [346, 42, 76],
        [398, 54, 58],
      ];
      buildings.forEach(([x, w, h], bIdx) => {
        ctx.fillStyle = "#0b1120";
        ctx.fillRect(x, 256 - h, w, h);
        for (let wy = 256 - h + 10; wy < 246; wy += 12) {
          for (let wx = x + 8; wx < x + w - 10; wx += 12) {
            if ((wx + wy + bIdx * 7) % 3 !== 0) {
              ctx.fillStyle = (wx + bIdx) % 2 === 0 ? "#fde047" : "#fbbf24";
              ctx.fillRect(wx, wy, 5, 6);
            }
          }
        }
      });
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createWallBoardTexture(sessions: AgentSession[]): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 640;
  canvas.height = 240;
  const ctx = canvas.getContext("2d");

  const activeCount = sessions.filter(
    (s) => s.state !== "offline" && s.state !== "idle"
  ).length;
  const hostCount = new Set(sessions.map((s) => s.hostId)).size;
  const hasAlert = sessions.some(
    (s) => s.state === "waiting_approval" || s.state === "error"
  );

  if (ctx) {
    ctx.fillStyle = "#0f172a";
    ctx.fillRect(0, 0, 640, 240);

    // Subtle dashboard grid
    ctx.strokeStyle = "rgba(56, 189, 248, 0.1)";
    ctx.lineWidth = 1;
    for (let x = 32; x < 640; x += 32) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, 240);
      ctx.stroke();
    }

    // Header bar
    ctx.fillStyle = "#1e293b";
    ctx.fillRect(0, 0, 640, 42);
    ctx.fillStyle = "#38bdf8";
    ctx.font = "700 19px Inter, system-ui, sans-serif";
    ctx.fillText("DESKLOFT // LIVE LAB TELEMETRY", 22, 27);

    // Live KPI Cards
    const cards = [
      {
        label: "ACTIVE AGENTS",
        val: `${activeCount} / ${sessions.length}`,
        color: "#22d39b",
      },
      {
        label: "HOSTS ONLINE",
        val: `${hostCount} ${hostCount === 1 ? "HOST" : "HOSTS"}`,
        color: "#38bdf8",
      },
      {
        label: "CLUSTER STATUS",
        val: hasAlert ? "ATTENTION" : "HEALTHY",
        color: hasAlert ? "#fbbf24" : "#a855f7",
      },
    ];
    cards.forEach((c, idx) => {
      const x = 22 + idx * 202;
      ctx.fillStyle = "#162235";
      ctx.strokeStyle = "rgba(148, 163, 184, 0.25)";
      ctx.lineWidth = 2;
      ctx.fillRect(x, 56, 188, 76);
      ctx.strokeRect(x, 56, 188, 76);

      ctx.fillStyle = "#94a3b8";
      ctx.font = "600 11px Inter, system-ui, sans-serif";
      ctx.fillText(c.label, x + 14, 78);

      ctx.fillStyle = c.color;
      ctx.font = "700 24px Inter, system-ui, sans-serif";
      ctx.fillText(c.val, x + 14, 114);
    });

    // Live Per-Agent Tool Call Bars
    const maxCalls = Math.max(4, ...sessions.map((s) => s.metrics.toolCalls));
    const slotW = sessions.length > 0 ? Math.min(144, 588 / sessions.length) : 144;
    sessions.slice(0, 6).forEach((s, i) => {
      const x = 26 + i * slotW;
      const barW = slotW - 20;
      const ratio = Math.min(1, (s.metrics.toolCalls + 1) / (maxCalls + 1));
      const barH = Math.max(12, Math.round(ratio * 56));
      const color = AGENT_ACCENT[s.agentKind];

      ctx.fillStyle = "rgba(30, 41, 59, 0.7)";
      ctx.fillRect(x, 148, barW, 56);

      ctx.fillStyle = color;
      ctx.fillRect(x, 204 - barH, barW, barH);

      ctx.fillStyle = "#e2e8f0";
      ctx.font = "600 11px Inter, system-ui, sans-serif";
      ctx.fillText(`${s.displayName} (${s.metrics.toolCalls})`, x, 224);
    });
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

    ctx.fillStyle = "#334155";
    ctx.font = "700 18px Inter, system-ui, sans-serif";
    ctx.fillText("SPRINT BOARD", 22, 34);

    ctx.strokeStyle = "#cbd5e1";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(145, 48);
    ctx.lineTo(145, 218);
    ctx.moveTo(280, 48);
    ctx.lineTo(280, 218);
    ctx.stroke();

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
      <mesh position={[0, 0.24, 0]} castShadow>
        <cylinderGeometry args={[0.22, 0.16, 0.48, 16]} />
        <meshStandardMaterial color="#e07a5f" roughness={0.7} />
      </mesh>
      <mesh position={[0, 0.46, 0]}>
        <cylinderGeometry args={[0.2, 0.2, 0.04, 16]} />
        <meshStandardMaterial color="#5c4033" roughness={0.95} />
      </mesh>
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

function MiniSucculent({ position }: { position: [number, number, number] }) {
  return (
    <group position={position}>
      <mesh position={[0, 0.06, 0]} castShadow>
        <cylinderGeometry args={[0.075, 0.06, 0.12, 12]} />
        <meshStandardMaterial color="#f8fafc" roughness={0.5} />
      </mesh>
      <mesh position={[0, 0.14, 0]} scale={[1.1, 0.75, 1.1]} castShadow>
        <dodecahedronGeometry args={[0.085, 0]} />
        <meshStandardMaterial color="#22c55e" roughness={0.65} />
      </mesh>
    </group>
  );
}

export function ServerRack({ position }: { position: [number, number, number] }) {
  const ledRefs = useRef<(THREE.MeshStandardMaterial | null)[]>([]);

  useFrame(({ clock }) => {
    const t = clock.getElapsedTime();
    ledRefs.current.forEach((mat, i) => {
      if (!mat) return;
      mat.emissiveIntensity =
        1.2 + Math.max(0, Math.sin(t * (3.2 + i * 0.9) + i * 1.9)) * 1.9;
    });
  });

  return (
    <group position={position}>
      {/* Main Cabinet */}
      <RoundedBox
        args={[0.94, 2.08, 0.74]}
        radius={0.05}
        smoothness={3}
        position={[0, 1.04, 0]}
        castShadow
        receiveShadow
      >
        <meshStandardMaterial color="#1e293b" roughness={0.45} metalness={0.35} />
      </RoundedBox>
      {/* Top Cooling Vent Plate */}
      <mesh position={[0, 2.09, 0]}>
        <boxGeometry args={[0.74, 0.02, 0.54]} />
        <meshStandardMaterial color="#334155" metalness={0.5} roughness={0.4} />
      </mesh>
      {/* Subtle Top Cyan Lab Accent Strip */}
      <mesh position={[0, 1.96, 0.375]}>
        <boxGeometry args={[0.8, 0.03, 0.015]} />
        <meshStandardMaterial
          color="#38bdf8"
          emissive="#38bdf8"
          emissiveIntensity={1.2}
        />
      </mesh>
      {/* Server Blade Units with Bright Dual Blinking LEDs */}
      {[0.32, 0.66, 1.0, 1.34, 1.68].map((y, idx) => (
        <group key={idx} position={[0, y, 0.372]}>
          <mesh>
            <boxGeometry args={[0.8, 0.24, 0.02]} />
            <meshStandardMaterial color="#0f172a" roughness={0.35} />
          </mesh>
          {/* Perforated Vent Grille */}
          <mesh position={[-0.14, 0, 0.014]}>
            <boxGeometry args={[0.42, 0.09, 0.008]} />
            <meshStandardMaterial color="#334155" roughness={0.55} />
          </mesh>
          {/* Primary Blinking Status LED Bar */}
          <mesh position={[0.21, 0.02, 0.018]}>
            <boxGeometry args={[0.1, 0.032, 0.014]} />
            <meshStandardMaterial
              ref={(el) => {
                ledRefs.current[idx] = el;
              }}
              color={idx % 2 === 0 ? "#22d39b" : "#38bdf8"}
              emissive={idx % 2 === 0 ? "#22d39b" : "#38bdf8"}
              emissiveIntensity={1.8}
            />
          </mesh>
          {/* Secondary Activity Dot */}
          <mesh position={[0.31, 0.02, 0.018]}>
            <sphereGeometry args={[0.022, 10, 10]} />
            <meshStandardMaterial
              color="#fbbf24"
              emissive="#fbbf24"
              emissiveIntensity={idx === 1 || idx === 3 ? 1.4 : 0.4}
            />
          </mesh>
        </group>
      ))}
    </group>
  );
}

export function Bookshelf({ position }: { position: [number, number, number] }) {
  const bookColors = [
    "#ff5f45",
    "#32b8ff",
    "#fbbf24",
    "#22d39b",
    "#a855f7",
    "#f43f5e",
    "#0ea5e9",
  ];
  return (
    <group position={position}>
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
                position={[
                  -0.46 + b * 0.145 + (row % 2) * 0.05,
                  y + 0.02 + h / 2,
                  0.02,
                ]}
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
  sessions,
  theme,
}: {
  sessions: AgentSession[];
  theme: ResolvedTheme;
}) {
  const palette = LIGHTING_PALETTES[theme];
  const boardTex = useMemo(() => createWallBoardTexture(sessions), [sessions]);
  const whiteboardTex = useMemo(() => createWhiteboardTexture(), []);
  const skyTex = useMemo(() => createSkyWindowTexture(theme), [theme]);

  useEffect(() => {
    return () => {
      boardTex.dispose();
    };
  }, [boardTex]);

  useEffect(() => {
    return () => {
      skyTex.dispose();
    };
  }, [skyTex]);

  useEffect(() => {
    return () => {
      whiteboardTex.dispose();
    };
  }, [whiteboardTex]);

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
        <meshStandardMaterial color={palette.wallColor} roughness={0.85} />
      </RoundedBox>

      {/* Warm Oak Baseboard Trim */}
      <mesh position={[0, 0.12, -5.45]}>
        <boxGeometry args={[16.1, 0.24, 0.06]} />
        <meshStandardMaterial color="#d4a373" roughness={0.7} />
      </mesh>

      {/* Warm Wood Slat Accent Feature */}
      <group position={[0.4, 2.1, -5.44]}>
        {Array.from({ length: 14 }).map((_, i) => (
          <mesh key={i} position={[-2.6 + i * 0.4, 0, 0]} castShadow>
            <boxGeometry args={[0.14, 3.7, 0.07]} />
            <meshStandardMaterial color="#cfa072" roughness={0.72} />
          </mesh>
        ))}
      </group>

      {/* Live Data-Driven Telemetry Wall Display */}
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
            emissiveIntensity={theme === "evening" ? 0.8 : 0.45}
            roughness={0.3}
          />
        </mesh>
      </group>

      {/* Sticky-Note Sprint Whiteboard */}
      <group position={[3.35, 2.25, -5.38]}>
        <RoundedBox args={[2.65, 1.55, 0.07]} radius={0.04} smoothness={2} castShadow>
          <meshStandardMaterial color="#cbd5e1" metalness={0.3} roughness={0.4} />
        </RoundedBox>
        <mesh position={[0, 0, 0.04]}>
          <planeGeometry args={[2.5, 1.4]} />
          <meshStandardMaterial map={whiteboardTex} roughness={0.35} />
        </mesh>
        <mesh position={[0, -0.78, 0.09]} castShadow>
          <boxGeometry args={[1.4, 0.05, 0.1]} />
          <meshStandardMaterial color="#94a3b8" roughness={0.4} />
        </mesh>
      </group>

      {/* Left Architectural Wall with Recessed Loft Windows */}
      <group position={[-7.95, 0, 0]}>
        <mesh position={[0, 0.65, 0]} receiveShadow>
          <boxGeometry args={[0.28, 1.3, 11.4]} />
          <meshStandardMaterial color={palette.leftWallColor} roughness={0.85} />
        </mesh>
        <mesh position={[0, 3.85, 0]} receiveShadow>
          <boxGeometry args={[0.28, 0.7, 11.4]} />
          <meshStandardMaterial color={palette.leftWallColor} roughness={0.85} />
        </mesh>
        <mesh position={[0, 2.1, -4.7]} receiveShadow>
          <boxGeometry args={[0.28, 4.2, 2.0]} />
          <meshStandardMaterial color={palette.leftWallColor} roughness={0.85} />
        </mesh>
        <mesh position={[0, 2.1, 4.7]} receiveShadow>
          <boxGeometry args={[0.28, 4.2, 2.0]} />
          <meshStandardMaterial color={palette.leftWallColor} roughness={0.85} />
        </mesh>

        {/* Recessed Sky + Fluffy Clouds Window Backdrop */}
        <mesh position={[-0.08, 2.4, 0]} rotation={[0, Math.PI / 2, 0]}>
          <planeGeometry args={[7.4, 2.25]} />
          <meshBasicMaterial map={skyTex} />
        </mesh>

        {/* Outer Dark Aluminum Window Frame + Mullions */}
        <mesh position={[0.08, 3.5, 0]}>
          <boxGeometry args={[0.18, 0.1, 7.52]} />
          <meshStandardMaterial color="#334155" roughness={0.4} />
        </mesh>
        <mesh position={[0.08, 1.36, 0]}>
          <boxGeometry args={[0.18, 0.08, 7.52]} />
          <meshStandardMaterial color="#334155" roughness={0.4} />
        </mesh>
        {[-3.7, -1.85, 0, 1.85, 3.7].map((z, idx) => (
          <mesh key={idx} position={[0.08, 2.43, z]}>
            <boxGeometry args={[0.16, 2.22, 0.09]} />
            <meshStandardMaterial color="#334155" roughness={0.4} />
          </mesh>
        ))}
        <mesh position={[0.08, 2.46, 0]}>
          <boxGeometry args={[0.14, 0.07, 7.46]} />
          <meshStandardMaterial color="#334155" roughness={0.4} />
        </mesh>

        {/* Warm Oak Window Sill + Cute Mini Succulents */}
        <RoundedBox
          args={[0.46, 0.08, 7.75]}
          radius={0.02}
          smoothness={2}
          position={[0.16, 1.31, 0]}
          castShadow
        >
          <meshStandardMaterial color="#d4a373" roughness={0.65} />
        </RoundedBox>
        <MiniSucculent position={[0.22, 1.35, -1.2]} />
        <MiniSucculent position={[0.22, 1.35, 1.4]} />

        <mesh position={[0.16, 0.12, 0]}>
          <boxGeometry args={[0.06, 0.24, 11.2]} />
          <meshStandardMaterial color="#d4a373" roughness={0.7} />
        </mesh>
      </group>

      {/* Back-Left Tech Corner */}
      <ServerRack position={[-6.7, 0, -4.7]} />
      <Bookshelf position={[-5.1, 0, -4.95]} />
      <PottedPlant position={[-6.9, 0, -2.5]} scale={1.15} />
    </group>
  );
}

export interface LoungeSpot {
  position: [number, number, number];
  rotationY: number;
  seated: boolean;
}

export const LOUNGE_ORIGIN: [number, number, number] = [3.85, 0, -0.1];
const SOFA_LOCAL: [number, number, number] = [0.2, 0, 0.55];
const SOFA_ROT_Y = -0.18;

function sofaSeatWorld(localX: number, localZ: number): [number, number, number] {
  const cos = Math.cos(SOFA_ROT_Y);
  const sin = Math.sin(SOFA_ROT_Y);
  const wx = LOUNGE_ORIGIN[0] + SOFA_LOCAL[0] + localX * cos + localZ * sin;
  const wz = LOUNGE_ORIGIN[2] + SOFA_LOCAL[2] - localX * sin + localZ * cos;
  return [wx, 0.03, wz];
}

/**
 * Ordered lounge seats: first two idle agents always sit on the sofa cushions,
 * third sits on the lounge pouf, fourth chills by the espresso bar.
 */
export const LOUNGE_SPOTS: LoungeSpot[] = [
  { position: sofaSeatWorld(-0.44, 0.08), rotationY: SOFA_ROT_Y, seated: true },
  { position: sofaSeatWorld(0.44, 0.08), rotationY: SOFA_ROT_Y, seated: true },
  {
    position: [LOUNGE_ORIGIN[0] - 0.95, 0.02, LOUNGE_ORIGIN[2] + 1.45],
    rotationY: 0.72,
    seated: true,
  },
  {
    position: [LOUNGE_ORIGIN[0] - 0.25, 0, LOUNGE_ORIGIN[2] - 1.2],
    rotationY: 0.2,
    seated: false,
  },
];

export function LoungeArea({
  position,
  theme,
}: {
  position: [number, number, number];
  theme: ResolvedTheme;
}) {
  const palette = LIGHTING_PALETTES[theme];
  const isEvening = theme === "evening";

  return (
    <group position={position}>
      {/* Cozy Woven Lounge Rug */}
      <RoundedBox
        args={[3.6, 0.02, 4.9]}
        radius={0.01}
        smoothness={2}
        position={[0.1, 0.01, 0.2]}
        receiveShadow
      >
        <meshStandardMaterial color={palette.loungeRugColor} roughness={0.95} />
      </RoundedBox>

      {/* Pantry / Coffee Bar Counter at back of lounge */}
      <group position={[0.15, 0, -2.05]}>
        <RoundedBox
          args={[2.3, 0.92, 0.78]}
          radius={0.05}
          smoothness={3}
          position={[0, 0.46, 0]}
          castShadow
          receiveShadow
        >
          <meshStandardMaterial color="#f8fafc" roughness={0.6} />
        </RoundedBox>
        {[-0.72, 0, 0.72].map((x, idx) => (
          <group key={idx} position={[x, 0.46, 0.395]}>
            <mesh>
              <boxGeometry args={[0.64, 0.74, 0.012]} />
              <meshStandardMaterial color="#eef2f6" roughness={0.55} />
            </mesh>
            <mesh position={[0.2, 0.14, 0.02]}>
              <boxGeometry args={[0.025, 0.14, 0.025]} />
              <meshStandardMaterial color="#94a3b8" metalness={0.6} roughness={0.3} />
            </mesh>
          </group>
        ))}

        <RoundedBox
          args={[2.38, 0.06, 0.84]}
          radius={0.02}
          smoothness={2}
          position={[0, 0.95, 0]}
          castShadow
        >
          <meshStandardMaterial color="#d4a373" roughness={0.65} />
        </RoundedBox>

        {/* Detailed Retro Espresso Machine */}
        <group position={[-0.48, 0.98, 0]}>
          <RoundedBox
            args={[0.48, 0.06, 0.42]}
            radius={0.015}
            smoothness={2}
            position={[0, 0.03, 0.03]}
            castShadow
          >
            <meshStandardMaterial color="#cbd5e1" metalness={0.65} roughness={0.28} />
          </RoundedBox>
          <RoundedBox
            args={[0.46, 0.36, 0.22]}
            radius={0.04}
            smoothness={3}
            position={[0, 0.24, -0.07]}
            castShadow
          >
            <meshStandardMaterial color="#0ea5e9" roughness={0.32} metalness={0.15} />
          </RoundedBox>
          <RoundedBox
            args={[0.46, 0.11, 0.38]}
            radius={0.04}
            smoothness={3}
            position={[0, 0.39, 0.01]}
            castShadow
          >
            <meshStandardMaterial color="#0284c7" roughness={0.3} metalness={0.2} />
          </RoundedBox>
          <mesh position={[0, 0.31, 0.1]}>
            <cylinderGeometry args={[0.055, 0.045, 0.06, 12]} />
            <meshStandardMaterial color="#475569" metalness={0.7} roughness={0.3} />
          </mesh>
          <mesh position={[0.12, 0.39, 0.205]}>
            <circleGeometry args={[0.032, 16]} />
            <meshStandardMaterial color="#f8fafc" roughness={0.3} />
          </mesh>
          <mesh position={[0, 0.11, 0.1]} castShadow>
            <cylinderGeometry args={[0.042, 0.034, 0.09, 14]} />
            <meshStandardMaterial color="#ffffff" roughness={0.35} />
          </mesh>
        </group>

        <mesh position={[0.25, 1.04, 0.08]} castShadow>
          <cylinderGeometry args={[0.055, 0.048, 0.12, 14]} />
          <meshStandardMaterial color="#ffffff" roughness={0.35} />
        </mesh>
        <mesh position={[0.44, 1.04, -0.02]} castShadow>
          <cylinderGeometry args={[0.055, 0.048, 0.12, 14]} />
          <meshStandardMaterial color="#fde047" roughness={0.35} />
        </mesh>
        <mesh position={[0.75, 1.1, -0.06]} castShadow>
          <cylinderGeometry args={[0.09, 0.09, 0.24, 16]} />
          <meshStandardMaterial color="#e0f2fe" transparent opacity={0.65} roughness={0.2} />
        </mesh>
      </group>

      {/* Forward-Facing Cushioned Lounge Sofa (local +Z faces camera & workstations cleanly) */}
      <group position={SOFA_LOCAL} rotation={[0, SOFA_ROT_Y, 0]}>
        {/* Wooden Feet */}
        {[
          [-0.92, 0.04, -0.32],
          [0.92, 0.04, -0.32],
          [-0.92, 0.04, 0.32],
          [0.92, 0.04, 0.32],
        ].map(([x, y, z], idx) => (
          <mesh key={idx} position={[x, y, z]} castShadow>
            <cylinderGeometry args={[0.035, 0.028, 0.08, 10]} />
            <meshStandardMaterial color="#b07d4f" roughness={0.65} />
          </mesh>
        ))}
        {/* Seat Base (top at y = 0.43) */}
        <RoundedBox
          args={[2.16, 0.34, 0.88]}
          radius={0.09}
          smoothness={4}
          position={[0, 0.26, 0]}
          castShadow
          receiveShadow
        >
          <meshStandardMaterial color="#64748b" roughness={0.85} />
        </RoundedBox>
        {/* Backrest on local -Z */}
        <RoundedBox
          args={[2.16, 0.56, 0.24]}
          radius={0.1}
          smoothness={4}
          position={[0, 0.62, -0.34]}
          castShadow
        >
          <meshStandardMaterial color="#64748b" roughness={0.85} />
        </RoundedBox>
        {/* Armrests */}
        <RoundedBox
          args={[0.22, 0.44, 0.88]}
          radius={0.08}
          smoothness={3}
          position={[-0.98, 0.44, 0]}
          castShadow
        >
          <meshStandardMaterial color="#64748b" roughness={0.85} />
        </RoundedBox>
        <RoundedBox
          args={[0.22, 0.44, 0.88]}
          radius={0.08}
          smoothness={3}
          position={[0.98, 0.44, 0]}
          castShadow
        >
          <meshStandardMaterial color="#64748b" roughness={0.85} />
        </RoundedBox>
        {/* Throw Pillows tucked neatly in the outer corners */}
        <RoundedBox
          args={[0.3, 0.28, 0.11]}
          radius={0.055}
          smoothness={3}
          position={[-0.78, 0.56, -0.16]}
          rotation={[-0.12, 0.32, 0.12]}
          castShadow
        >
          <meshStandardMaterial color="#ff5f45" roughness={0.8} />
        </RoundedBox>
        <RoundedBox
          args={[0.3, 0.28, 0.11]}
          radius={0.055}
          smoothness={3}
          position={[0.78, 0.56, -0.16]}
          rotation={[-0.12, -0.32, -0.12]}
          castShadow
        >
          <meshStandardMaterial color="#32b8ff" roughness={0.8} />
        </RoundedBox>
      </group>

      {/* Round Oak Coffee Table positioned cleanly in front of the sofa (zero overlap) */}
      <group position={[-0.02, 0, 1.82]}>
        <mesh position={[0, 0.35, 0]} castShadow receiveShadow>
          <cylinderGeometry args={[0.46, 0.46, 0.05, 24]} />
          <meshStandardMaterial color="#d4a373" roughness={0.65} />
        </mesh>
        <mesh position={[0, 0.175, 0]} castShadow>
          <cylinderGeometry args={[0.05, 0.12, 0.35, 12]} />
          <meshStandardMaterial color="#334155" roughness={0.5} />
        </mesh>
        <mesh position={[0.12, 0.38, -0.04]}>
          <cylinderGeometry args={[0.07, 0.07, 0.01, 14]} />
          <meshStandardMaterial color="#475569" roughness={0.8} />
        </mesh>
        <mesh position={[0.12, 0.435, -0.04]} castShadow>
          <cylinderGeometry args={[0.044, 0.038, 0.1, 14]} />
          <meshStandardMaterial color="#ffffff" roughness={0.35} />
        </mesh>
      </group>

      {/* Cozy Lounge Pouf / Ottoman beside Coffee Table (for 3rd idle buddy) */}
      <mesh position={[-0.95, 0.2, 1.45]} castShadow receiveShadow>
        <cylinderGeometry args={[0.3, 0.32, 0.4, 20]} />
        <meshStandardMaterial color="#94a3b8" roughness={0.85} />
      </mesh>

      {/* Corner Potted Plant beside Coffee Bar */}
      <PottedPlant position={[1.55, 0, -2.0]} scale={1.08} />

      {/* Warm Standing Floor Lamp beside Sofa (switches on in Evening mode!) */}
      <group position={[1.48, 0, -0.02]}>
        <mesh position={[0, 0.025, 0]} castShadow>
          <cylinderGeometry args={[0.2, 0.22, 0.05, 18]} />
          <meshStandardMaterial color="#334155" metalness={0.5} roughness={0.4} />
        </mesh>
        <mesh position={[0, 0.9, 0]} castShadow>
          <cylinderGeometry args={[0.024, 0.028, 1.75, 12]} />
          <meshStandardMaterial color="#475569" metalness={0.55} roughness={0.35} />
        </mesh>
        <mesh position={[0, 1.82, 0]} castShadow>
          <cylinderGeometry args={[0.18, 0.28, 0.36, 20, 1, false]} />
          <meshStandardMaterial
            color="#fef3c7"
            emissive="#f59e0b"
            emissiveIntensity={isEvening ? 1.55 : 0.08}
            roughness={0.65}
          />
        </mesh>
        {isEvening && (
          <pointLight
            position={[0, 1.65, 0.1]}
            color="#ffcf7d"
            intensity={palette.warmLampIntensity}
            distance={10}
            decay={1.6}
          />
        )}
      </group>
    </group>
  );
}
