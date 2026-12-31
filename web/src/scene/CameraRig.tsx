import { useEffect, useMemo, useRef, type ComponentRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import * as THREE from "three";
import { useReducedMotion } from "../reducedMotion";
import { cameraFocusForTarget } from "./layout.ts";
import {
  OVERVIEW_CAMERA_POS,
  OVERVIEW_CAMERA_TARGET,
  overviewCamera,
  type Room,
  type Vec3,
} from "./room.ts";

const MIN_ZOOM_OUT = 24;

type OrbitControlsHandle = ComponentRef<typeof OrbitControls>;

interface CameraRigProps {
  room: Room;
  /** True when the selected agent has no place in the scene, so the whole room is shown. */
  selectionHasNoPlace: boolean;
  /** See `Selection.selectionKey`. */
  selectionKey: string | null;
  focusTarget: Vec3 | null;
  focusNonce: number;
  resetNonce: number;
}

export function CameraRig({
  room,
  selectionHasNoPlace,
  selectionKey,
  focusTarget,
  focusNonce,
  resetNonce,
}: CameraRigProps) {
  const controlsRef = useRef<OrbitControlsHandle>(null);
  const reducedMotion = useReducedMotion();
  const camera = useThree((state) => state.camera);
  const aspect = useThree((state) => state.size.width / Math.max(1, state.size.height));
  const overview = useMemo(() => overviewCamera(room, aspect), [room, aspect]);
  const zoomOut = Math.max(
    MIN_ZOOM_OUT,
    1.3 * new THREE.Vector3(...overview.position).distanceTo(new THREE.Vector3(...overview.target))
  );

  // Never lowered, because a lower limit would move a camera that is already further away.
  const maxDistance = useRef(zoomOut);
  maxDistance.current = Math.max(maxDistance.current, zoomOut);

  const desiredPos = useRef(new THREE.Vector3(...OVERVIEW_CAMERA_POS));
  const desiredTarget = useRef(new THREE.Vector3(...OVERVIEW_CAMERA_TARGET));
  const animating = useRef(false);
  /** Real time, because `FreezeScene` can stop the clock of the scene. */
  const lastFrameAt = useRef(performance.now());
  /** Whether the user is looking at the overview and has not moved the camera. */
  const inOverview = useRef(true);

  // Every event creates a new layout, but only a new selection or position may move the camera.
  const focusKey = focusTarget?.join();
  useEffect(() => {
    if (focusTarget) {
      const framing = cameraFocusForTarget(focusTarget);
      desiredPos.current.set(...framing.position);
      desiredTarget.current.set(...framing.target);
      animating.current = true;
      inOverview.current = false;
    }
  }, [selectionKey, focusKey, focusNonce]);

  const showOverview = () => {
    desiredPos.current.set(...overview.position);
    desiredTarget.current.set(...overview.target);
    animating.current = true;
    inOverview.current = true;
  };

  // Separate effects, so that an earlier reset does not count again when something else changes.
  useEffect(() => {
    if (resetNonce > 0) showOverview();
  }, [resetNonce]);
  useEffect(() => {
    if (selectionHasNoPlace) showOverview();
  }, [selectionHasNoPlace]);
  // The room or the window changed its size.
  useEffect(() => {
    if (inOverview.current) showOverview();
  }, [overview]);

  useFrame(() => {
    const now = performance.now();
    const delta = (now - lastFrameAt.current) / 1000;
    lastFrameAt.current = now;
    if (!animating.current || !controlsRef.current) return;
    const step = reducedMotion ? 1 : Math.min(1, delta * 5.2);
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
      enableDamping={!reducedMotion}
      dampingFactor={0.08}
      minDistance={3.8}
      maxDistance={maxDistance.current}
      maxPolarAngle={Math.PI / 2.15}
      target={OVERVIEW_CAMERA_TARGET}
      onStart={() => {
        // Yield immediately when the user grabs or zooms the camera manually
        animating.current = false;
        inOverview.current = false;
      }}
    />
  );
}
