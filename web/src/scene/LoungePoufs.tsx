import { FURNITURE_SPOTS, POUF_SPOTS } from "./loungeSpots";

const POUF_COLORS = ["#94a3b8", "#e0a458", "#7dd3c0", "#c4b5fd"];

/** Extra seats, so that every agent with a desk has its own lounge spot. */
export function LoungePoufs({ capacity }: { capacity: number }) {
  const extraCount = Math.max(0, capacity - FURNITURE_SPOTS);
  return (
    <>
      {POUF_SPOTS.slice(0, extraCount).map(([x, z], index) => (
        <mesh
          key={index}
          position={[x, 0.2, z]}
          castShadow
          receiveShadow
        >
          <cylinderGeometry args={[0.3, 0.32, 0.4, 20]} />
          <meshStandardMaterial color={POUF_COLORS[index % POUF_COLORS.length]} roughness={0.85} />
        </mesh>
      ))}
    </>
  );
}
