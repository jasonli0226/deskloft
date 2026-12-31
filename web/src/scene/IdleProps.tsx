import { useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { RoundedBox } from "@react-three/drei";
import * as THREE from "three";
import { HANDHELD_PHONE_BASE_TILT_X } from "./idleActivity";

const spriteTextureCache = new Map<string, THREE.CanvasTexture>();
let phoneScreenTexture: THREE.CanvasTexture | null = null;

function getGlyphTexture(glyph: string, color: string): THREE.CanvasTexture {
  const key = `${glyph}:${color}`;
  const cached = spriteTextureCache.get(key);
  if (cached) return cached;

  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.clearRect(0, 0, 128, 128);
    ctx.font =
      '900 84px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    ctx.strokeStyle = "rgba(15, 23, 42, 0.85)";
    ctx.lineWidth = 12;
    ctx.strokeText(glyph, 64, 68);
    ctx.shadowColor = color;
    ctx.shadowBlur = 16;
    ctx.fillStyle = color;
    ctx.fillText(glyph, 64, 68);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  spriteTextureCache.set(key, tex);
  return tex;
}

function getPhoneScreenTexture(): THREE.CanvasTexture {
  if (phoneScreenTexture) return phoneScreenTexture;

  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 200;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const bg = ctx.createLinearGradient(0, 0, 0, 200);
    bg.addColorStop(0, "#38bdf8");
    bg.addColorStop(0.55, "#6366f1");
    bg.addColorStop(1, "#ec4899");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, 128, 200);

    // Status bar pill
    ctx.fillStyle = "rgba(15, 23, 42, 0.55)";
    ctx.beginPath();
    ctx.roundRect(42, 10, 44, 10, 5);
    ctx.fill();

    // Cute mini app/feed cards on screen
    ctx.fillStyle = "rgba(255, 255, 255, 0.9)";
    ctx.beginPath();
    ctx.roundRect(14, 34, 100, 52, 10);
    ctx.fill();

    ctx.fillStyle = "#fde047";
    ctx.beginPath();
    ctx.arc(36, 60, 13, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = "#334155";
    ctx.fillRect(58, 50, 44, 8);
    ctx.fillStyle = "#94a3b8";
    ctx.fillRect(58, 64, 34, 6);

    // Bottom colorful tiles / game buttons
    const tiles = [
      { x: 14, y: 100, w: 46, h: 42, c: "#fef08a" },
      { x: 68, y: 100, w: 46, h: 42, c: "#86efac" },
      { x: 14, y: 150, w: 100, h: 34, c: "rgba(255,255,255,0.88)" },
    ];
    for (const tile of tiles) {
      ctx.fillStyle = tile.c;
      ctx.beginPath();
      ctx.roundRect(tile.x, tile.y, tile.w, tile.h, 8);
      ctx.fill();
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  phoneScreenTexture = tex;
  return tex;
}

/** Glossy translucent cartoon snore bubble attached near the avatar's mouth. */
export function SleepingSnoreBubble({
  bubbleRef,
}: {
  bubbleRef: React.RefObject<THREE.Group | null>;
}) {
  return (
    <group ref={bubbleRef} position={[0.055, -0.09, 0.36]}>
      <mesh position={[0.01, -0.005, 0.045]}>
        <sphereGeometry args={[0.072, 18, 16]} />
        <meshPhysicalMaterial
          color="#bae6fd"
          emissive="#7dd3fc"
          emissiveIntensity={0.25}
          transparent
          opacity={0.74}
          roughness={0.08}
          clearcoat={1}
          clearcoatRoughness={0.08}
        />
      </mesh>
      {/* Crisp white cartoon bubble specular highlight */}
      <mesh position={[-0.012, 0.022, 0.098]}>
        <sphereGeometry args={[0.018, 10, 10]} />
        <meshBasicMaterial color="#ffffff" transparent opacity={0.92} />
      </mesh>
    </group>
  );
}

/** Staggered rising Zzz sprites floating above a napping buddy. */
export function SleepingZzzParticles({
  scale,
  seedOffset,
}: {
  scale: number;
  seedOffset: number;
}) {
  const spritesRef = useRef<(THREE.Sprite | null)[]>([]);
  const textures = useMemo(
    () => [
      getGlyphTexture("z", "#bae6fd"),
      getGlyphTexture("Z", "#e0f2fe"),
      getGlyphTexture("Z", "#7dd3fc"),
    ],
    []
  );

  useFrame(({ clock }) => {
    const t = clock.getElapsedTime();
    spritesRef.current.forEach((sprite, idx) => {
      if (!sprite) return;
      const phase = ((t * 0.36 + seedOffset * 0.17 + idx / 3) % 1 + 1) % 1;
      const y = (1.52 + phase * 0.62) * scale;
      const x = (0.16 + phase * 0.24 + Math.sin(phase * Math.PI * 2 + idx) * 0.05) * scale;
      const z = (0.06 + Math.cos(phase * Math.PI * 2) * 0.04) * scale;
      sprite.position.set(x, y, z);

      const size = (0.17 + idx * 0.035 + phase * 0.14) * scale;
      sprite.scale.set(size, size, 1);

      const mat = sprite.material as THREE.SpriteMaterial;
      const fadeIn = Math.min(1, phase / 0.18);
      const fadeOut = Math.min(1, (1 - phase) / 0.28);
      mat.opacity = Math.max(0, Math.min(fadeIn, fadeOut) * 0.95);
    });
  });

  return (
    <group>
      {textures.map((tex, idx) => (
        <sprite
          key={idx}
          ref={(el) => {
            spritesRef.current[idx] = el;
          }}
          renderOrder={8}
        >
          <spriteMaterial
            map={tex}
            transparent
            opacity={0}
            depthWrite={false}
          />
        </sprite>
      ))}
    </group>
  );
}

/** Glowing 3D smartphone held between the buddy's hands. */
export function HandheldPhone({
  phoneRef,
}: {
  phoneRef: React.RefObject<THREE.Group | null>;
}) {
  const screenTex = useMemo(() => getPhoneScreenTexture(), []);

  return (
    <group
      ref={phoneRef}
      position={[0, 0.72, 0.32]}
      rotation={[HANDHELD_PHONE_BASE_TILT_X, 0, 0]}
    >
      {/* Sleek dark bezel body */}
      <RoundedBox args={[0.17, 0.26, 0.022]} radius={0.018} smoothness={3} castShadow>
        <meshStandardMaterial color="#0f172a" roughness={0.3} metalness={0.55} />
      </RoundedBox>
      {/* Subtle luminous screen rim glow sitting between bezel (-0.011) and screen */}
      <mesh position={[0, 0, -0.0118]} rotation={[0, Math.PI, 0]}>
        <planeGeometry args={[0.156, 0.24]} />
        <meshBasicMaterial
          color="#38bdf8"
          transparent
          opacity={0.26}
          depthWrite={false}
          toneMapped={false}
        />
      </mesh>
      {/* Glowing screen facing the buddy & overhead camera */}
      <mesh position={[0, 0, -0.0126]} rotation={[0, Math.PI, 0]}>
        <planeGeometry args={[0.146, 0.23]} />
        <meshBasicMaterial map={screenTex} toneMapped={false} />
      </mesh>
      {/* Soft screen illumination onto the buddy's face and chest */}
      <pointLight
        position={[0, 0.04, -0.09]}
        color="#7dd3fc"
        intensity={0.55}
        distance={1.2}
        decay={2}
      />
      {/* Back camera island + dual lenses (visible when viewed from front-3/4) */}
      <RoundedBox
        args={[0.062, 0.066, 0.008]}
        radius={0.01}
        smoothness={2}
        position={[0.036, 0.072, 0.013]}
      >
        <meshStandardMaterial color="#1e293b" roughness={0.35} metalness={0.5} />
      </RoundedBox>
      <mesh position={[0.024, 0.084, 0.018]} rotation={[Math.PI / 2, 0, 0]}>
        <cylinderGeometry args={[0.011, 0.011, 0.004, 12]} />
        <meshStandardMaterial color="#38bdf8" metalness={0.8} roughness={0.15} />
      </mesh>
      <mesh position={[0.048, 0.06, 0.018]} rotation={[Math.PI / 2, 0, 0]}>
        <cylinderGeometry args={[0.011, 0.011, 0.004, 12]} />
        <meshStandardMaterial color="#38bdf8" metalness={0.8} roughness={0.15} />
      </mesh>
    </group>
  );
}

/** Ceramic coffee mug with handle and rising steam wisps attached to the arm. */
export function CoffeeMugProp({ seedOffset }: { seedOffset: number }) {
  const steamRefs = useRef<(THREE.Mesh | null)[]>([]);

  useFrame(({ clock }) => {
    const t = clock.getElapsedTime();
    steamRefs.current.forEach((puff, idx) => {
      if (!puff) return;
      const phase = ((t * 0.55 + seedOffset * 0.23 + idx / 3) % 1 + 1) % 1;
      puff.position.set(
        Math.sin(phase * Math.PI * 2 + idx * 1.4) * 0.022,
        0.08 + phase * 0.22,
        Math.cos(phase * Math.PI * 2 + idx) * 0.016
      );
      const s = 0.75 + phase * 1.15;
      puff.scale.set(s, s, s);
      const mat = puff.material as THREE.MeshBasicMaterial;
      mat.opacity = Math.sin(phase * Math.PI) * 0.78;
    });
  });

  return (
    <group position={[-0.068, -0.052, 0.032]} rotation={[Math.PI / 2, 0, 0]}>
      {/* Warm ceramic mug body */}
      <mesh castShadow>
        <cylinderGeometry args={[0.056, 0.046, 0.115, 16]} />
        <meshStandardMaterial color="#fef3c7" roughness={0.35} />
      </mesh>
      {/* Espresso liquid surface */}
      <mesh position={[0, 0.048, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <circleGeometry args={[0.049, 16]} />
        <meshStandardMaterial color="#451a03" roughness={0.25} />
      </mesh>
      {/* Curved mug handle facing the mitten fingers */}
      <mesh position={[0.056, 0, -0.01]} rotation={[0, 0.35, -Math.PI / 2]}>
        <torusGeometry args={[0.032, 0.01, 8, 14, Math.PI]} />
        <meshStandardMaterial color="#fef3c7" roughness={0.35} />
      </mesh>
      {/* Rising steam puffs */}
      {[0, 1, 2].map((idx) => (
        <mesh
          key={idx}
          ref={(el) => {
            steamRefs.current[idx] = el;
          }}
        >
          <sphereGeometry args={[0.026, 10, 10]} />
          <meshBasicMaterial
            color="#f8fafc"
            transparent
            opacity={0}
            depthWrite={false}
          />
        </mesh>
      ))}
    </group>
  );
}

/** Cozy low-poly over-ear headphones sized for the chibi squircle head. */
export function HeadphonesProp({ accentColor }: { accentColor: string }) {
  return (
    <group position={[0, 0.02, 0]}>
      {/* Curved headband arch hugging the crown */}
      <mesh scale={[1.14, 0.94, 1]} castShadow>
        <torusGeometry args={[0.415, 0.032, 12, 28, Math.PI]} />
        <meshStandardMaterial color="#1e293b" roughness={0.38} metalness={0.35} />
      </mesh>
      {/* Soft horizontal top cushion pad along the crown arch */}
      <mesh
        position={[0, 0.39, 0]}
        rotation={[0, 0, Math.PI / 2]}
        scale={[0.85, 1, 1]}
      >
        <capsuleGeometry args={[0.034, 0.16, 6, 10]} />
        <meshStandardMaterial color="#334155" roughness={0.7} />
      </mesh>
      {/* Left & right over-ear cups */}
      {[-1, 1].map((sign) => (
        <group key={sign} position={[sign * 0.455, -0.01, 0]}>
          {/* Inner foam ear cushion */}
          <mesh position={[-sign * 0.025, 0, 0]} rotation={[0, 0, Math.PI / 2]}>
            <cylinderGeometry args={[0.115, 0.115, 0.045, 18]} />
            <meshStandardMaterial color="#0f172a" roughness={0.8} />
          </mesh>
          {/* Outer metallic ear cup */}
          <mesh position={[sign * 0.015, 0, 0]} rotation={[0, 0, Math.PI / 2]} castShadow>
            <cylinderGeometry args={[0.095, 0.11, 0.055, 18]} />
            <meshStandardMaterial color="#334155" roughness={0.32} metalness={0.45} />
          </mesh>
          {/* Glowing accent ring */}
          <mesh position={[sign * 0.044, 0, 0]} rotation={[0, sign * (Math.PI / 2), 0]}>
            <torusGeometry args={[0.064, 0.013, 10, 20]} />
            <meshStandardMaterial
              color={accentColor}
              emissive={accentColor}
              emissiveIntensity={1.2}
            />
          </mesh>
        </group>
      ))}
    </group>
  );
}

/** Floating musical note sprites rising around a vibing buddy. */
export function MusicNotesParticles({
  scale,
  seedOffset,
  accentColor,
}: {
  scale: number;
  seedOffset: number;
  accentColor: string;
}) {
  const spritesRef = useRef<(THREE.Sprite | null)[]>([]);
  const textures = useMemo(
    () => [
      getGlyphTexture("♪", accentColor),
      getGlyphTexture("♫", "#fde047"),
      getGlyphTexture("♪", "#f472b6"),
    ],
    [accentColor]
  );

  useFrame(({ clock }) => {
    const t = clock.getElapsedTime();
    spritesRef.current.forEach((sprite, idx) => {
      if (!sprite) return;
      const phase = ((t * 0.48 + seedOffset * 0.19 + idx / 3) % 1 + 1) % 1;
      const side = idx % 2 === 0 ? 1 : -1;
      const y = (1.36 + phase * 0.68) * scale;
      const x =
        (side * (0.34 + phase * 0.22) + Math.sin(phase * Math.PI * 3 + idx) * 0.06) *
        scale;
      const z = (0.08 + Math.cos(phase * Math.PI * 2 + idx) * 0.05) * scale;
      sprite.position.set(x, y, z);

      const size = (0.19 + Math.sin(phase * Math.PI) * 0.09) * scale;
      sprite.scale.set(size, size, 1);

      const mat = sprite.material as THREE.SpriteMaterial;
      const fadeIn = Math.min(1, phase / 0.16);
      const fadeOut = Math.min(1, (1 - phase) / 0.26);
      mat.opacity = Math.max(0, Math.min(fadeIn, fadeOut) * 0.95);
    });
  });

  return (
    <group>
      {textures.map((tex, idx) => (
        <sprite
          key={idx}
          ref={(el) => {
            spritesRef.current[idx] = el;
          }}
          renderOrder={8}
        >
          <spriteMaterial
            map={tex}
            transparent
            opacity={0}
            depthWrite={false}
          />
        </sprite>
      ))}
    </group>
  );
}
