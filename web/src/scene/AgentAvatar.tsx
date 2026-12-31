import { useEffect, useMemo, useRef, useState } from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";
import { useReducedMotion } from "../reducedMotion";
import { useLabStore } from "../store";
import {
  AGENT_ACCENT,
  STATE_COLOR,
  type AgentSession,
} from "../types";
import { ChibiArm, applyArmJoints, type ChibiArmRefs } from "./ChibiArm";
import { ChibiLeg, applyLegJoints, type ChibiLegRefs } from "./ChibiLeg";
import { DeskLabel } from "./DeskLabel";
import { describeDeskLabel, fullName } from "./deskLabelModel";
import { getFaceTexture, stateToExpression } from "./FaceExpression";
import { computeArmsPose } from "./armPose";
import { computeLegsPose, type AvatarPosture } from "./legPose";
import {
  computeIdlePose,
  handheldPhoneTiltX,
  hashSessionSeed,
  idleCycleDurationMs,
  idleStatus,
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

interface AgentAvatarProps {
  session: AgentSession;
  /** The main agent of the desk: this agent, or the one it helps. */
  deskSessionId: string;
  deskPosition: [number, number, number];
  loungeSpot: LoungeSpot;
  seatIndex?: number;
  scale?: number;
  selected: boolean;
  /** Whether labels must leave space for each other. */
  crowded: boolean;
  onSelect: () => void;
}

export function AgentAvatar({
  session,
  deskSessionId,
  deskPosition,
  loungeSpot,
  seatIndex = 0,
  scale = 1,
  selected,
  crowded,
  onSelect,
}: AgentAvatarProps) {
  const moverRef = useRef<THREE.Group>(null);
  const bodyRef = useRef<THREE.Group>(null);
  const headRef = useRef<THREE.Group>(null);
  const leftShoulderRef = useRef<THREE.Group>(null);
  const leftElbowRef = useRef<THREE.Group>(null);
  const leftWristRef = useRef<THREE.Group>(null);
  const rightShoulderRef = useRef<THREE.Group>(null);
  const rightElbowRef = useRef<THREE.Group>(null);
  const rightWristRef = useRef<THREE.Group>(null);
  const leftArmRefs = useMemo<ChibiArmRefs>(
    () => ({ shoulder: leftShoulderRef, elbow: leftElbowRef, wrist: leftWristRef }),
    []
  );
  const rightArmRefs = useMemo<ChibiArmRefs>(
    () => ({ shoulder: rightShoulderRef, elbow: rightElbowRef, wrist: rightWristRef }),
    []
  );
  const leftHipRef = useRef<THREE.Group>(null);
  const leftKneeRef = useRef<THREE.Group>(null);
  const leftAnkleRef = useRef<THREE.Group>(null);
  const rightHipRef = useRef<THREE.Group>(null);
  const rightKneeRef = useRef<THREE.Group>(null);
  const rightAnkleRef = useRef<THREE.Group>(null);
  const leftLegRefs = useMemo<ChibiLegRefs>(
    () => ({ hip: leftHipRef, knee: leftKneeRef, ankle: leftAnkleRef }),
    []
  );
  const rightLegRefs = useMemo<ChibiLegRefs>(
    () => ({ hip: rightHipRef, knee: rightKneeRef, ankle: rightAnkleRef }),
    []
  );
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
  const reducedMotion = useReducedMotion();
  const holdsPose = connectionLost || reducedMotion;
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
    if (holdsPose) return;
    const id = window.setInterval(() => {
      setBlinking(true);
      window.setTimeout(() => setBlinking(false), 140);
    }, 3400 + Math.random() * 1800);
    return () => window.clearInterval(id);
  }, [holdsPose]);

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
    if (idleOverride || holdsPose) return;
    const dwellMs = idleCycleDurationMs(session.sessionId);
    const id = window.setInterval(() => {
      setIdleCycle((c) => c + 1);
    }, dwellMs);
    return () => window.clearInterval(id);
  }, [session.state, session.sessionId, idleOverride, holdsPose]);

  useEffect(() => {
    if (idleActivity !== "stretch" && wasYawningRef.current) {
      wasYawningRef.current = false;
      setYawning(false);
    }
  }, [idleActivity]);

  useFrame(({ clock }, delta) => {
    const t = clock.getElapsedTime();
    if (!moverRef.current || !bodyRef.current || !headRef.current) {
      return;
    }

    const inLounge = session.state === "idle";
    const targetX = inLounge ? loungeSpot.position[0] : deskPosition[0];
    const targetY = inLounge ? loungeSpot.position[1] : deskPosition[1];
    const targetZ = inLounge ? loungeSpot.position[2] : deskPosition[2] - 0.14;
    const targetRotY = inLounge ? loungeSpot.rotationY : 0;

    const wasInitialized = initializedRef.current;
    if (!wasInitialized) {
      moverRef.current.position.set(targetX, targetY, targetZ);
      moverRef.current.rotation.y = targetRotY;
      initializedRef.current = true;
    }

    const dx = targetX - moverRef.current.position.x;
    const dz = targetZ - moverRef.current.position.z;
    const dist = Math.hypot(dx, dz);
    const isWalking = !reducedMotion && dist > 0.08;
    if (isWalking !== wasWalkingRef.current) {
      wasWalkingRef.current = isWalking;
      setWalking(isWalking);
    }

    // Without motion, the agent is at once where it belongs.
    const step = reducedMotion ? 1 : Math.min(1, delta * 3.2);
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
    moverRef.current.rotation.y += diff * (reducedMotion ? 1 : Math.min(1, delta * 6.5));

    // Gentle idle breathing squash-and-stretch (respecting optional sub-agent scale)
    const breathe = Math.sin(t * 2.4) * 0.022;
    bodyRef.current.scale.set(
      scale * (1 - breathe * 0.5),
      scale * (1 + breathe),
      scale * (1 - breathe * 0.5)
    );
    bodyRef.current.position.y = 0;

    headRef.current.rotation.set(0, 0, 0);

    const posture: AvatarPosture = isWalking
      ? "walking"
      : inLounge && !loungeSpot.seated
        ? "standing"
        : "seated";
    const jointBlend = !wasInitialized || holdsPose ? 1 : Math.min(1, delta * 10);

    if (isWalking) {
      // Cute bouncy waddle between desk and lounge!
      bodyRef.current.position.y = Math.abs(Math.sin(t * 10)) * 0.11;
      headRef.current.rotation.z = Math.sin(t * 10) * 0.08;
      const arms = computeArmsPose({
        walking: true,
        state: session.state,
        t,
        seedOffset,
        reducedMotion: holdsPose,
      });
      applyArmJoints(leftArmRefs, arms.left, jointBlend);
      applyArmJoints(rightArmRefs, arms.right, jointBlend);
      const legs = computeLegsPose({
        posture: "walking",
        state: session.state,
        t,
        seedOffset,
        reducedMotion: holdsPose,
      });
      applyLegJoints(leftLegRefs, legs.left, jointBlend);
      applyLegJoints(rightLegRefs, legs.right, jointBlend);
      return;
    }

    let sipAmount = 0;
    let stretchAmount = 0;
    let phoneTap = 0;

    switch (session.state) {
      case "coding":
      case "terminal": {
        headRef.current.rotation.x = 0.09 + Math.sin(t * 4.5) * 0.035;
        headRef.current.rotation.z = Math.sin(t * 2.8) * 0.055;
        break;
      }
      case "reading":
      case "browsing": {
        headRef.current.rotation.y = Math.sin(t * 1.9) * 0.3;
        headRef.current.rotation.x = 0.05;
        break;
      }
      case "thinking": {
        headRef.current.rotation.z = Math.sin(t * 2.0) * 0.1;
        headRef.current.rotation.x = -0.06;
        break;
      }
      case "waiting_approval": {
        bodyRef.current.position.y = Math.abs(Math.sin(t * 6.2)) * 0.15;
        headRef.current.rotation.z = Math.sin(t * 5) * 0.12;
        break;
      }
      case "error": {
        headRef.current.rotation.x = 0.14;
        headRef.current.rotation.z = Math.sin(t * 9) * 0.11;
        break;
      }
      case "idle": {
        const pose = computeIdlePose(idleActivity, t, seedOffset);
        sipAmount = pose.sipAmount;
        stretchAmount = pose.stretchAmount;
        phoneTap = pose.phoneTap;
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

    const arms = computeArmsPose({
      walking: false,
      state: session.state,
      idleActivity: inLounge ? idleActivity : undefined,
      t,
      seedOffset,
      reducedMotion: holdsPose,
      sipAmount,
      stretchAmount,
      phoneTap,
    });
    applyArmJoints(leftArmRefs, arms.left, jointBlend);
    applyArmJoints(rightArmRefs, arms.right, jointBlend);

    const legs = computeLegsPose({
      posture,
      state: session.state,
      idleActivity: inLounge ? idleActivity : undefined,
      t,
      seedOffset,
      reducedMotion: holdsPose,
      stretchAmount,
    });
    applyLegJoints(leftLegRefs, legs.left, jointBlend);
    applyLegJoints(rightLegRefs, legs.right, jointBlend);
  });

  if (session.state === "offline") {
    return null;
  }

  const label = describeDeskLabel(session, {
    selected,
    crowded,
    idleStatus: showIdleProps ? idleStatus(idleActivity) : undefined,
  });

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
        <ChibiArm side="left" color={color} refs={leftArmRefs} />
        <ChibiArm side="right" color={color} refs={rightArmRefs}>
          {showIdleProps && idleActivity === "coffee" && (
            <CoffeeMugProp seedOffset={seedOffset} />
          )}
        </ChibiArm>

        {/* Articulated Vinyl Chibi Legs */}
        <ChibiLeg side="left" color={color} refs={leftLegRefs} />
        <ChibiLeg side="right" color={color} refs={rightLegRefs} />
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

      {/* Overhead label travels with the buddy! */}
      <DeskLabel
        id={session.sessionId}
        desk={deskSessionId}
        makesWay={deskSessionId !== session.sessionId}
        label={label}
        tooltip={fullName(session)}
        accentColor={color}
        stateColor={stateColor}
        urgent={isUrgent}
        position={[0, 1.75 * scale + (scale < 1 ? 0.16 : 0), 0]}
        onSelect={onSelect}
      />
    </group>
  );
}
