import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { RoundedBox } from "@react-three/drei";
import * as THREE from "three";
import type { ActivityState } from "../types";

interface WorkstationComputerProps {
  state: ActivityState;
  stateColor: string;
  accentColor: string;
  screenBoost: number;
}

const screenTextureCache = new Map<string, THREE.CanvasTexture>();

function createScreenTexture(state: ActivityState, color: string): THREE.CanvasTexture {
  const key = `${state}:${color}`;
  const cached = screenTextureCache.get(key);
  if (cached) return cached;

  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 160;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    // Dark IDE / OS chrome
    ctx.fillStyle = state === "offline" ? "#0b1120" : "#0f172a";
    ctx.fillRect(0, 0, 256, 160);

    // Top window bar with traffic lights
    ctx.fillStyle = "#1e293b";
    ctx.fillRect(0, 0, 256, 20);
    ["#ef4444", "#f59e0b", "#22c55e"].forEach((dot, idx) => {
      ctx.fillStyle = dot;
      ctx.beginPath();
      ctx.arc(14 + idx * 14, 10, 4, 0, Math.PI * 2);
      ctx.fill();
    });

    if (state !== "offline") {
      // Left sidebar
      ctx.fillStyle = "#162032";
      ctx.fillRect(0, 20, 46, 140);
      for (let i = 0; i < 6; i++) {
        ctx.fillStyle = i === 1 ? color : "#334155";
        ctx.fillRect(8, 30 + i * 16, 28, 6);
      }

      if (state === "waiting_approval" || state === "error") {
        // Big modal alert dialog in center of screen
        ctx.fillStyle = "rgba(15, 23, 42, 0.9)";
        ctx.strokeStyle = color;
        ctx.lineWidth = 4;
        ctx.fillRect(72, 46, 152, 76);
        ctx.strokeRect(72, 46, 152, 76);

        ctx.fillStyle = color;
        ctx.font = "700 28px Inter, system-ui, sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(state === "error" ? "! ERR" : "? OK", 148, 84);
      } else {
        // Syntax-highlighted code / terminal bars (bright & crisp at distance)
        const palette = [color, "#38bdf8", "#c084fc", "#f8fafc", "#4ade80"];
        for (let row = 0; row < 8; row++) {
          const y = 28 + row * 15;
          const indent = (row % 3) * 14;
          const w1 = 52 + ((row * 31) % 72);
          ctx.fillStyle = palette[row % palette.length];
          ctx.fillRect(58 + indent, y, w1, 8);
          if (row % 2 === 0) {
            ctx.fillStyle = "#94a3b8";
            ctx.fillRect(58 + indent + w1 + 8, y, 40, 8);
          }
        }
      }
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  screenTextureCache.set(key, tex);
  return tex;
}

export function WorkstationComputer({
  state,
  stateColor,
  accentColor,
  screenBoost,
}: WorkstationComputerProps) {
  const monitorMatRef = useRef<THREE.MeshStandardMaterial>(null);
  const laptopMatRef = useRef<THREE.MeshStandardMaterial>(null);
  const beaconMatRef = useRef<THREE.MeshStandardMaterial>(null);

  const isActive = state !== "offline" && state !== "idle";
  const isUrgent = state === "waiting_approval" || state === "error";

  const screenTex = useMemo(
    () => createScreenTexture(state, stateColor),
    [state, stateColor]
  );

  useEffect(() => {
    // Textures are cached globally by (state, color), so do not dispose on state swap.
  }, []);

  useFrame(({ clock }) => {
    const t = clock.getElapsedTime();
    const glow = (isActive ? 0.85 + Math.sin(t * 3.8) * 0.15 : 0.16) * screenBoost;
    if (monitorMatRef.current) {
      monitorMatRef.current.emissiveIntensity = glow;
    }
    if (laptopMatRef.current) {
      laptopMatRef.current.emissiveIntensity = glow * 0.95;
    }
    if (beaconMatRef.current) {
      beaconMatRef.current.emissiveIntensity = isUrgent
        ? (1.7 + Math.sin(t * 9.5) * 1.1) * screenBoost
        : 0.45 * screenBoost;
    }
  });

  return (
    <group position={[0, 0.66, 0]}>
      {/* Soft Felt Desk Mat */}
      <RoundedBox
        args={[0.96, 0.008, 0.38]}
        radius={0.004}
        smoothness={2}
        position={[0, 0.004, -0.05]}
        receiveShadow
      >
        <meshStandardMaterial color="#334155" roughness={0.95} />
      </RoundedBox>

      {/* Mechanical Keyboard with Sculpted Keycap Rows */}
      <group position={[-0.08, 0.02, -0.09]}>
        <RoundedBox args={[0.46, 0.024, 0.16]} radius={0.008} smoothness={2} castShadow>
          <meshStandardMaterial color="#e2e8f0" roughness={0.45} />
        </RoundedBox>
        {[-0.042, -0.006, 0.03, 0.062].map((zOff, row) => (
          <mesh key={row} position={[0, 0.015, zOff]}>
            <boxGeometry args={[row === 3 ? 0.34 : 0.41, 0.01, 0.022]} />
            <meshStandardMaterial
              color={row === 0 ? accentColor : "#475569"}
              roughness={0.5}
            />
          </mesh>
        ))}
      </group>

      {/* Wireless Mouse */}
      <RoundedBox
        args={[0.075, 0.028, 0.115]}
        radius={0.022}
        smoothness={3}
        position={[0.28, 0.02, -0.08]}
        castShadow
      >
        <meshStandardMaterial color="#f8fafc" roughness={0.35} />
      </RoundedBox>

      {/* PRIMARY STUDIO MONITOR (left wing, angled inward toward buddy at (0, -Z)) */}
      <group position={[-0.56, 0, 0.08]} rotation={[0, -0.58, 0]}>
        {/* Aluminum Base Plate */}
        <RoundedBox args={[0.24, 0.016, 0.16]} radius={0.006} smoothness={2} position={[0, 0.008, 0.02]} castShadow>
          <meshStandardMaterial color="#cbd5e1" metalness={0.6} roughness={0.3} />
        </RoundedBox>
        {/* Neck / Stand Column leaning cleanly into rear VESA mount */}
        <mesh position={[0, 0.13, 0.045]} rotation={[-0.12, 0, 0]} castShadow>
          <boxGeometry args={[0.055, 0.24, 0.025]} />
          <meshStandardMaterial color="#cbd5e1" metalness={0.65} roughness={0.28} />
        </mesh>
        {/* Monitor Body (Silver Aluminum Back + Dark Front Bezel) */}
        <group position={[0, 0.27, 0.01]}>
          <RoundedBox args={[0.62, 0.38, 0.032]} radius={0.016} smoothness={3} castShadow>
            <meshStandardMaterial color="#e2e8f0" metalness={0.45} roughness={0.32} />
          </RoundedBox>
          {/* Thin Black Front Frame facing buddy (-Z) */}
          <mesh position={[0, 0, -0.017]} rotation={[0, Math.PI, 0]}>
            <planeGeometry args={[0.59, 0.35]} />
            <meshStandardMaterial color="#0f172a" roughness={0.4} />
          </mesh>
          {/* Glowing Code/Terminal Display */}
          <mesh position={[0, 0.005, -0.019]} rotation={[0, Math.PI, 0]}>
            <planeGeometry args={[0.55, 0.31]} />
            <meshStandardMaterial
              ref={monitorMatRef}
              map={screenTex}
              emissiveMap={screenTex}
              emissive="#ffffff"
              emissiveIntensity={0.85}
              roughness={0.25}
            />
          </mesh>
          {/* Subtle Brand Dot on Silver Back */}
          <mesh position={[0, 0.02, 0.018]}>
            <circleGeometry args={[0.024, 16]} />
            <meshStandardMaterial
              color={accentColor}
              emissive={accentColor}
              emissiveIntensity={isActive ? 0.65 : 0.15}
            />
          </mesh>
        </group>
      </group>

      {/* SECONDARY OPEN ALUMINUM LAPTOP (right wing, angled inward toward buddy at (0, -Z)) */}
      <group position={[0.56, 0, 0.06]} rotation={[0, 0.52, 0]}>
        {/* Aluminum Base Deck */}
        <RoundedBox args={[0.44, 0.018, 0.3]} radius={0.007} smoothness={2} position={[0, 0.009, 0]} castShadow>
          <meshStandardMaterial color="#e2e8f0" metalness={0.55} roughness={0.28} />
        </RoundedBox>
        {/* Dark Keyboard Recess + Trackpad on Laptop */}
        <mesh position={[0, 0.02, 0.02]}>
          <boxGeometry args={[0.36, 0.004, 0.14]} />
          <meshStandardMaterial color="#1e293b" roughness={0.6} />
        </mesh>
        <mesh position={[0, 0.02, -0.095]}>
          <boxGeometry args={[0.12, 0.003, 0.065]} />
          <meshStandardMaterial color="#94a3b8" roughness={0.4} />
        </mesh>
        {/* Hinged Lid + Bright Glowing Screen */}
        <group position={[0, 0.018, 0.145]} rotation={[0.24, 0, 0]}>
          <RoundedBox args={[0.44, 0.28, 0.016]} radius={0.008} smoothness={2} position={[0, 0.14, 0]} castShadow>
            <meshStandardMaterial color="#e2e8f0" metalness={0.55} roughness={0.26} />
          </RoundedBox>
          <mesh position={[0, 0.14, -0.01]} rotation={[0, Math.PI, 0]}>
            <planeGeometry args={[0.4, 0.245]} />
            <meshStandardMaterial
              ref={laptopMatRef}
              map={screenTex}
              emissiveMap={screenTex}
              emissive="#ffffff"
              emissiveIntensity={1.1}
              roughness={0.2}
            />
          </mesh>
          {/* Glowing Lid Emblem */}
          <mesh position={[0, 0.145, 0.01]}>
            <circleGeometry args={[0.022, 16]} />
            <meshStandardMaterial
              color={stateColor}
              emissive={stateColor}
              emissiveIntensity={isActive ? 0.9 : 0.2}
            />
          </mesh>
        </group>
      </group>

      {/* Cute Ceramic Coffee Mug */}
      <group position={[0.78, 0, -0.22]}>
        <mesh position={[0, 0.055, 0]} castShadow>
          <cylinderGeometry args={[0.044, 0.038, 0.11, 16]} />
          <meshStandardMaterial color="#ffffff" roughness={0.35} />
        </mesh>
        <mesh position={[0, 0.095, 0]}>
          <cylinderGeometry args={[0.036, 0.036, 0.02, 14]} />
          <meshStandardMaterial color="#451a03" roughness={0.4} />
        </mesh>
        <mesh position={[0.046, 0.058, 0]} rotation={[0, 0, -Math.PI / 2]}>
          <torusGeometry args={[0.024, 0.008, 8, 14, Math.PI]} />
          <meshStandardMaterial color="#ffffff" roughness={0.35} />
        </mesh>
      </group>

      {/* Status Beacon Desk Lamp (clearly visible front-right corner) */}
      <group position={[-0.78, 0, 0.24]}>
        <mesh position={[0, 0.018, 0]} castShadow>
          <cylinderGeometry args={[0.068, 0.076, 0.036, 16]} />
          <meshStandardMaterial color="#475569" metalness={0.45} roughness={0.4} />
        </mesh>
        <mesh position={[0, 0.1, 0]} castShadow>
          <sphereGeometry args={[0.062, 16, 14]} />
          <meshStandardMaterial
            ref={beaconMatRef}
            color={stateColor}
            emissive={stateColor}
            emissiveIntensity={0.45}
          />
        </mesh>
      </group>
    </group>
  );
}
