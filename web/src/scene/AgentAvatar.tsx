import { useEffect, useMemo, useRef, useState } from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";
import { useLabStore } from "../store";
import {
  AGENT_ACCENT,
  STATE_COLOR,
  type AgentSession,
} from "../types";
import { getFaceTexture, stateToExpression } from "./FaceExpression";
import {
  computeIdlePose,
  handheldPhoneTiltX,
  hashSessionSeed,
  idleBadgeText,
  idleCycleDurationMs,
  resolveIdleActivity,
} from "./idleActivity";
import {
  CoffeeMugProp,
  HandheldPhone,
  HeadphonesProp,
  MusicNotesParticles,
  SleepingSnoreBubble,
  SleepingZzzParticles,
} from "./IdleProps";
import type { LoungeSpot } from "./loungeSpots";
import { StatusBadge3D } from "./StatusBadge3D";

interface AgentAvatarProps {
  session: AgentSession;
  deskPosition: [number, number, number];
  loungeSpot: LoungeSpot;
  seatIndex?: number;
  scale?: number;
  onSelect: () => void;
}

interface ChibiArmProps {
  side: "left" | "right";
  color: string;
  armRef: React.RefObject<THREE.Group | null>;
  children?: React.ReactNode;
}

const STATE_BADGE: Record<AgentSession["state"], string> = {
  offline: "OFFLINE",
  idle: "LOUNGE · IDLE",
  thinking: "THINKING…",
  reading: "READING",
  coding: "CODING",
  terminal: "SHELL",
  browsing: "BROWSING",
  waiting_approval: "? APPROVAL",
  error: "! ERROR",
};

function ChibiArm({ side, color, armRef, children }: ChibiArmProps) {
  const sign = side === "left" ? -1 : 1;

  return (
    <group ref={armRef} position={[sign * 0.23, 0.77, 0.04]}>
      <mesh castShadow>
        <sphereGeometry args={[0.072, 16, 14]} />
        <meshPhysicalMaterial
          color={color}
          roughness={0.28}
          metalness={0.02}
          clearcoat={0.32}
          clearcoatRoughness={0.28}
        />
      </mesh>

      <mesh position={[sign * 0.02, -0.11, 0]} rotation={[0, 0, sign * 0.14]} castShadow>
        <cylinderGeometry args={[0.058, 0.072, 0.22, 16]} />
        <meshPhysicalMaterial
          color={color}
          roughness={0.28}
          metalness={0.02}
          clearcoat={0.32}
          clearcoatRoughness={0.28}
        />
      </mesh>

      <group position={[sign * 0.045, -0.25, 0.015]} rotation={[0.18, 0, sign * 0.08]}>
        <mesh scale={[1.05, 1.15, 0.74]} castShadow>
          <sphereGeometry args={[0.086, 18, 16]} />
          <meshPhysicalMaterial
            color={color}
            roughness={0.26}
            metalness={0.02}
            clearcoat={0.34}
            clearcoatRoughness={0.26}
          />
        </mesh>

        <mesh position={[sign * 0.01, -0.068, 0.008]} scale={[0.92, 0.85, 0.65]} castShadow>
          <sphereGeometry args={[0.064, 16, 14]} />
          <meshPhysicalMaterial
            color={color}
            roughness={0.26}
            metalness={0.02}
            clearcoat={0.34}
            clearcoatRoughness={0.26}
          />
        </mesh>

        <mesh
          position={[-sign * 0.072, -0.015, 0.022]}
          rotation={[0.25, 0, -sign * 0.85]}
          castShadow
        >
          <capsuleGeometry args={[0.028, 0.052, 8, 12]} />
          <meshPhysicalMaterial
            color={color}
            roughness={0.26}
            metalness={0.02}
            clearcoat={0.34}
            clearcoatRoughness={0.26}
          />
        </mesh>
      </group>
      {children}
    </group>
  );
}

export function AgentAvatar({
  session,
  deskPosition,
  loungeSpot,
  seatIndex = 0,
  scale = 1,
  onSelect,
}: AgentAvatarProps) {
  const moverRef = useRef<THREE.Group>(null);
  const bodyRef = useRef<THREE.Group>(null);
  const headRef = useRef<THREE.Group>(null);
  const leftArmRef = useRef<THREE.Group>(null);
  const rightArmRef = useRef<THREE.Group>(null);
  const snoreBubbleRef = useRef<THREE.Group>(null);
  const phoneRef = useRef<THREE.Group>(null);
  const initializedRef = useRef(false);
  const wasWalkingRef = useRef(false);
  const wasYawningRef = useRef(false);
  const wasIdleRef = useRef(session.state === "idle");

  const [blinking, setBlinking] = useState(false);
  const [walking, setWalking] = useState(false);
  const [yawning, setYawning] = useState(false);
  const [idleCycle, setIdleCycle] = useState(0);

  const idleOverride = useLabStore(
    (s) => s.idleOverrides[session.sessionId] ?? null
  );
  const connectionLost = useLabStore((s) => s.lostAt !== null);
  const seedOffset = useMemo(
    () => (hashSessionSeed(session.sessionId) % 1000) * 0.013,
    [session.sessionId]
  );

  const idleActivity = resolveIdleActivity({
    sessionId: session.sessionId,
    seated: loungeSpot.seated,
    cycleIndex: idleCycle,
    seatIndex,
    override: idleOverride,
  });
  const showIdleProps = session.state === "idle" && !walking;

  const color = AGENT_ACCENT[session.agentKind];
  const stateColor = STATE_COLOR[session.state];
  const isUrgent =
    session.state === "waiting_approval" || session.state === "error";
  const expr = stateToExpression(
    session.state,
    blinking,
    showIdleProps ? idleActivity : undefined,
    showIdleProps && idleActivity === "stretch" && yawning
  );
  const faceTexture = getFaceTexture(expr);

  useEffect(() => {
    if (connectionLost) return;
    const id = window.setInterval(() => {
      setBlinking(true);
      window.setTimeout(() => setBlinking(false), 140);
    }, 3400 + Math.random() * 1800);
    return () => window.clearInterval(id);
  }, [connectionLost]);

  // Automatically rotate idle activities while lounging unless user pinned one
  useEffect(() => {
    const isIdle = session.state === "idle";
    if (!isIdle) {
      if (wasIdleRef.current) {
        wasIdleRef.current = false;
        setIdleCycle((c) => c + 1);
      }
      if (wasYawningRef.current) {
        wasYawningRef.current = false;
        setYawning(false);
      }
      return;
    }
    wasIdleRef.current = true;
    if (idleOverride || connectionLost) return;
    const dwellMs = idleCycleDurationMs(session.sessionId);
    const id = window.setInterval(() => {
      setIdleCycle((c) => c + 1);
    }, dwellMs);
    return () => window.clearInterval(id);
  }, [session.state, session.sessionId, idleOverride, connectionLost]);

  useEffect(() => {
    if (idleActivity !== "stretch" && wasYawningRef.current) {
      wasYawningRef.current = false;
      setYawning(false);
    }
  }, [idleActivity]);

  useFrame(({ clock }, delta) => {
    const t = clock.getElapsedTime();
    if (
      !moverRef.current ||
      !bodyRef.current ||
      !headRef.current ||
      !leftArmRef.current ||
      !rightArmRef.current
    ) {
      return;
    }

    const inLounge = session.state === "idle";
    const targetX = inLounge ? loungeSpot.position[0] : deskPosition[0];
    const targetY = inLounge ? loungeSpot.position[1] : deskPosition[1];
    const targetZ = inLounge ? loungeSpot.position[2] : deskPosition[2] - 0.14;
    const targetRotY = inLounge ? loungeSpot.rotationY : 0;

    if (!initializedRef.current) {
      moverRef.current.position.set(targetX, targetY, targetZ);
      moverRef.current.rotation.y = targetRotY;
      initializedRef.current = true;
    }

    const dx = targetX - moverRef.current.position.x;
    const dz = targetZ - moverRef.current.position.z;
    const dist = Math.hypot(dx, dz);
    const isWalking = dist > 0.08;
    if (isWalking !== wasWalkingRef.current) {
      wasWalkingRef.current = isWalking;
      setWalking(isWalking);
    }

    const step = Math.min(1, delta * 3.2);
    moverRef.current.position.x = THREE.MathUtils.lerp(
      moverRef.current.position.x,
      targetX,
      step
    );
    moverRef.current.position.y = THREE.MathUtils.lerp(
      moverRef.current.position.y,
      targetY,
      step
    );
    moverRef.current.position.z = THREE.MathUtils.lerp(
      moverRef.current.position.z,
      targetZ,
      step
    );

    // Face travel direction while walking, then settle smoothly into seat orientation
    const desiredYaw = isWalking ? Math.atan2(dx, dz) : targetRotY;
    let diff = desiredYaw - moverRef.current.rotation.y;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    moverRef.current.rotation.y += diff * Math.min(1, delta * 6.5);

    // Gentle idle breathing squash-and-stretch (respecting optional sub-agent scale)
    const breathe = Math.sin(t * 2.4) * 0.022;
    bodyRef.current.scale.set(
      scale * (1 - breathe * 0.5),
      scale * (1 + breathe),
      scale * (1 - breathe * 0.5)
    );
    bodyRef.current.position.y = 0;

    headRef.current.rotation.set(0, 0, 0);
    leftArmRef.current.rotation.set(-0.55, 0, -0.18);
    rightArmRef.current.rotation.set(-0.55, 0, 0.18);

    if (isWalking) {
      // Cute bouncy waddle between desk and lounge!
      bodyRef.current.position.y = Math.abs(Math.sin(t * 10)) * 0.11;
      leftArmRef.current.rotation.x = Math.sin(t * 10) * 0.55;
      rightArmRef.current.rotation.x = -Math.sin(t * 10) * 0.55;
      headRef.current.rotation.z = Math.sin(t * 10) * 0.08;
      return;
    }

    switch (session.state) {
      case "coding":
      case "terminal": {
        const speed = session.state === "coding" ? 14 : 9.5;
        leftArmRef.current.rotation.x = -1.08 + Math.sin(t * speed) * 0.18;
        leftArmRef.current.rotation.z = 0.24;
        rightArmRef.current.rotation.x = -1.08 + Math.cos(t * speed) * 0.18;
        rightArmRef.current.rotation.z = -0.24;
        headRef.current.rotation.x = 0.09 + Math.sin(t * 4.5) * 0.035;
        headRef.current.rotation.z = Math.sin(t * 2.8) * 0.055;
        break;
      }
      case "reading":
      case "browsing": {
        headRef.current.rotation.y = Math.sin(t * 1.9) * 0.3;
        headRef.current.rotation.x = 0.05;
        leftArmRef.current.rotation.x = -0.82;
        leftArmRef.current.rotation.z = 0.16;
        rightArmRef.current.rotation.x = -1.02;
        rightArmRef.current.rotation.z = -0.14 + Math.sin(t * 2.6) * 0.12;
        break;
      }
      case "thinking": {
        headRef.current.rotation.z = Math.sin(t * 2.0) * 0.1;
        headRef.current.rotation.x = -0.06;
        leftArmRef.current.rotation.x = -0.85;
        leftArmRef.current.rotation.z = 0.18;
        rightArmRef.current.rotation.x = -1.92 + Math.sin(t * 2.0) * 0.05;
        rightArmRef.current.rotation.z = -0.52;
        break;
      }
      case "waiting_approval": {
        bodyRef.current.position.y = Math.abs(Math.sin(t * 6.2)) * 0.15;
        leftArmRef.current.rotation.x = -2.65;
        leftArmRef.current.rotation.z = -0.45 + Math.sin(t * 9) * 0.28;
        rightArmRef.current.rotation.x = -2.65;
        rightArmRef.current.rotation.z = 0.45 - Math.sin(t * 9) * 0.28;
        headRef.current.rotation.z = Math.sin(t * 5) * 0.12;
        break;
      }
      case "error": {
        headRef.current.rotation.x = 0.14;
        headRef.current.rotation.z = Math.sin(t * 9) * 0.11;
        leftArmRef.current.rotation.x = -2.1;
        leftArmRef.current.rotation.z = 0.42;
        rightArmRef.current.rotation.x = -2.1;
        rightArmRef.current.rotation.z = -0.42;
        break;
      }
      case "idle": {
        const pose = computeIdlePose(idleActivity, t, seedOffset);
        bodyRef.current.scale.set(
          scale * (1 - pose.breathe * 0.5),
          scale * (1 + pose.breathe),
          scale * (1 - pose.breathe * 0.5)
        );
        bodyRef.current.position.y = pose.bodyY;
        headRef.current.rotation.set(
          pose.headRot[0],
          pose.headRot[1],
          pose.headRot[2]
        );
        leftArmRef.current.rotation.set(
          pose.leftArmRot[0],
          pose.leftArmRot[1],
          pose.leftArmRot[2]
        );
        rightArmRef.current.rotation.set(
          pose.rightArmRot[0],
          pose.rightArmRot[1],
          pose.rightArmRot[2]
        );

        if (snoreBubbleRef.current) {
          const s = pose.snoreBubbleScale;
          snoreBubbleRef.current.scale.set(s, s, s);
        }
        if (phoneRef.current) {
          phoneRef.current.position.y = 0.72 + Math.sin(t * 1.8 + seedOffset) * 0.012;
          phoneRef.current.rotation.x = handheldPhoneTiltX(pose.phoneTap);
        }
        if (pose.isYawning !== wasYawningRef.current) {
          wasYawningRef.current = pose.isYawning;
          setYawning(pose.isYawning);
        }
        break;
      }
      default:
        break;
    }
  });

  if (session.state === "offline") {
    return null;
  }

  const subtitle =
    session.state !== "idle"
      ? [session.activeTool, session.activeTarget].filter(Boolean).join(" · ") ||
        undefined
      : undefined;

  return (
    <group
      ref={moverRef}
      onClick={(e) => {
        e.stopPropagation();
        onSelect();
      }}
    >
      <group ref={bodyRef}>
        {/* Cute Pear / Bean Vinyl Torso */}
        <mesh position={[0, 0.66, 0]} scale={[1.05, 1.15, 0.9]} castShadow>
          <sphereGeometry args={[0.22, 24, 20]} />
          <meshPhysicalMaterial
            color={color}
            roughness={0.3}
            metalness={0.02}
            clearcoat={0.28}
            clearcoatRoughness={0.3}
          />
        </mesh>

        {/* Subtle Glowing Chest Emblem */}
        <mesh position={[0, 0.68, 0.195]}>
          <torusGeometry args={[0.055, 0.012, 10, 20]} />
          <meshBasicMaterial color="#ffffff" transparent opacity={0.5} />
        </mesh>

        {/* Big Oversized Pillowy Squircle Head */}
        <group ref={headRef} position={[0, 1.2, 0.02]}>
          <mesh scale={[1.26, 0.98, 0.96]} castShadow>
            <sphereGeometry args={[0.35, 32, 24]} />
            <meshPhysicalMaterial
              color={color}
              roughness={0.28}
              metalness={0.02}
              clearcoat={0.32}
              clearcoatRoughness={0.28}
            />
          </mesh>

          <mesh scale={[1.268, 0.988, 0.968]}>
            <sphereGeometry
              args={[
                0.356,
                32,
                20,
                Math.PI * 0.14,
                Math.PI * 0.72,
                Math.PI * 0.25,
                Math.PI * 0.52,
              ]}
            />
            <meshBasicMaterial
              map={faceTexture}
              transparent
              toneMapped={false}
              depthWrite={false}
            />
          </mesh>

          {showIdleProps && idleActivity === "sleeping" && (
            <SleepingSnoreBubble bubbleRef={snoreBubbleRef} />
          )}
          {showIdleProps && idleActivity === "music" && (
            <HeadphonesProp accentColor={color} />
          )}
        </group>

        {showIdleProps && idleActivity === "phone" && (
          <HandheldPhone phoneRef={phoneRef} />
        )}

        {/* Expressive Vinyl Arms & Sculpted Mitten Hands */}
        <ChibiArm side="left" color={color} armRef={leftArmRef} />
        <ChibiArm side="right" color={color} armRef={rightArmRef}>
          {showIdleProps && idleActivity === "coffee" && (
            <CoffeeMugProp seedOffset={seedOffset} />
          )}
        </ChibiArm>

        {/* Stubby Cute Legs */}
        <mesh position={[-0.1, 0.42, 0.14]} rotation={[1.25, 0, 0.12]} castShadow>
          <capsuleGeometry args={[0.058, 0.18, 10, 14]} />
          <meshPhysicalMaterial color={color} roughness={0.32} clearcoat={0.24} />
        </mesh>
        <mesh position={[0.1, 0.42, 0.14]} rotation={[1.25, 0, -0.12]} castShadow>
          <capsuleGeometry args={[0.058, 0.18, 10, 14]} />
          <meshPhysicalMaterial color={color} roughness={0.32} clearcoat={0.24} />
        </mesh>
      </group>

      {showIdleProps && idleActivity === "sleeping" && (
        <SleepingZzzParticles scale={scale} seedOffset={seedOffset} />
      )}
      {showIdleProps && idleActivity === "music" && (
        <MusicNotesParticles
          scale={scale}
          seedOffset={seedOffset}
          accentColor={color}
        />
      )}

      {/* Overhead 3D Billboard Status Pill travels with the buddy! */}
      <StatusBadge3D
        label={`${session.parentSessionId ? "↳ " : ""}${session.displayName} · ${
          session.state === "idle" && showIdleProps
            ? idleBadgeText(idleActivity, Boolean(session.parentSessionId))
            : STATE_BADGE[session.state]
        }`}
        subtitle={subtitle}
        accentColor={color}
        stateColor={stateColor}
        urgent={isUrgent}
        growWithDistance={!session.parentSessionId && session.state !== "idle"}
        position={[0, 1.9 * scale + (scale < 1 ? 0.16 : 0), 0]}
      />
    </group>
  );
}
