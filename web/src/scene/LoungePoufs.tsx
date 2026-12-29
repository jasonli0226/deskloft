import { FURNITURE_SPOTS, LOUNGE_SPOTS } from "./loungeSpots";

const POUF_COLORS = ["#94a3b8", "#e0a458", "#7dd3c0", "#c4b5fd"];

/** Extra seats, so that every agent with a desk has its own lounge spot. */
export function LoungePoufs({ capacity }: { capacity: number }) {
  return (
    <>
      {LOUNGE_SPOTS.slice(FURNITURE_SPOTS, capacity).map((spot, index) => (
        <mesh
          key={index}
          position={[spot.position[0], 0.2, spot.position[2]]}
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
