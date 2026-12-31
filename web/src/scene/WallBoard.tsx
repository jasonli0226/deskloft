import { useEffect, useMemo, useState } from "react";
import { RoundedBox } from "@react-three/drei";
import { useLabStore } from "../store";
import type { AgentSession } from "../types";
import type { ResolvedTheme } from "./lightingTheme";
import { buildWallBoard, type WallBoardModel } from "./wallBoardModel";
import { createWallBoardTexture } from "./wallBoardTexture";

const CLOCK_INTERVAL_MS = 15_000;

/** Wall screen that shows who needs attention and what every main agent is doing. */
export function WallBoard({
  position,
  sessions,
  theme,
}: {
  position: [number, number, number];
  sessions: AgentSession[];
  theme: ResolvedTheme;
}) {
  const lostAt = useLabStore((s) => s.lostAt);
  const [clock, setClock] = useState(() => Date.now());
  // Without a connection nobody knows whether an agent still waits, so its time stops.
  const now = lostAt ?? clock;
  useEffect(() => {
    const timer = window.setInterval(() => setClock(Date.now()), CLOCK_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, []);

  // Sessions change with every event, but the texture is only redrawn when the content does.
  const content = useMemo(() => JSON.stringify(buildWallBoard(sessions, now)), [sessions, now]);
  const texture = useMemo(
    () => createWallBoardTexture(JSON.parse(content) as WallBoardModel),
    [content]
  );
  useEffect(() => () => texture.dispose(), [texture]);

  return (
    <group position={position}>
      <RoundedBox args={[4.4, 1.65, 0.1]} radius={0.05} smoothness={3} castShadow>
        <meshStandardMaterial color="#1e293b" roughness={0.4} />
      </RoundedBox>
      <mesh position={[0, 0, 0.056]}>
        <planeGeometry args={[4.18, 1.48]} />
        <meshStandardMaterial
          map={texture}
          emissiveMap={texture}
          emissive="#ffffff"
          emissiveIntensity={theme === "evening" ? 0.8 : 0.45}
          roughness={0.3}
        />
      </mesh>
    </group>
  );
}
