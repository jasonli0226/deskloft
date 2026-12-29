import { useEffect, useRef, type ComponentRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import * as THREE from "three";
import {
  OVERVIEW_CAMERA_POS,
  OVERVIEW_CAMERA_TARGET,
  cameraFocusForTarget,
  type Vec3,
} from "./layout.ts";

type OrbitControlsHandle = ComponentRef<typeof OrbitControls>;

interface CameraRigProps {
  focusTarget: Vec3 | null;
  focusNonce: number;
  resetNonce: number;
}

export function CameraRig({
  focusTarget,
  focusNonce,
  resetNonce,
}: CameraRigProps) {
  const controlsRef = useRef<OrbitControlsHandle>(null);
  const { camera } = useThree();

  const desiredPos = useRef(new THREE.Vector3(...OVERVIEW_CAMERA_POS));
  const desiredTarget = useRef(new THREE.Vector3(...OVERVIEW_CAMERA_TARGET));
  const animating = useRef(false);

  useEffect(() => {
    if (focusTarget) {
      const framing = cameraFocusForTarget(focusTarget);
      desiredPos.current.set(...framing.position);
      desiredTarget.current.set(...framing.target);
      animating.current = true;
    }
  }, [focusTarget, focusNonce]);

  useEffect(() => {
    if (resetNonce === 0) return;
    desiredPos.current.set(...OVERVIEW_CAMERA_POS);
    desiredTarget.current.set(...OVERVIEW_CAMERA_TARGET);
    animating.current = true;
  }, [resetNonce]);

  useFrame((_, delta) => {
    if (!animating.current || !controlsRef.current) return;
    const step = Math.min(1, delta * 5.2);
    camera.position.lerp(desiredPos.current, step);
    controlsRef.current.target.lerp(desiredTarget.current, step);
    controlsRef.current.update();

    if (
      camera.position.distanceTo(desiredPos.current) < 0.04 &&
      controlsRef.current.target.distanceTo(desiredTarget.current) < 0.04
    ) {
      animating.current = false;
    }
  });

  return (
    <OrbitControls
      ref={controlsRef}
      makeDefault
      enableDamping
      dampingFactor={0.08}
      minDistance={3.8}
      maxDistance={24}
      maxPolarAngle={Math.PI / 2.15}
      target={OVERVIEW_CAMERA_TARGET}
      onStart={() => {
        // Yield immediately when the user grabs or zooms the camera manually
        animating.current = false;
      }}
    />
  );
}
