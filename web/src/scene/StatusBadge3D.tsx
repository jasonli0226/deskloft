import { useEffect, useMemo } from "react";
import * as THREE from "three";

interface StatusBadge3DProps {
  label: string;
  accentColor: string;
  stateColor: string;
  urgent: boolean;
  position?: [number, number, number];
}

function drawBadgeCanvas(
  label: string,
  accentColor: string,
  stateColor: string,
  urgent: boolean
): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 96;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;

  const padX = 16;
  const padY = 14;
  const w = canvas.width - padX * 2;
  const h = canvas.height - padY * 2;
  const radius = h / 2;

  ctx.clearRect(0, 0, canvas.width, canvas.height);

  if (urgent) {
    ctx.shadowColor = stateColor;
    ctx.shadowBlur = 16;
  }

  // Pill background
  ctx.fillStyle = "rgba(15, 23, 42, 0.92)";
  ctx.strokeStyle = stateColor;
  ctx.lineWidth = urgent ? 4 : 2.5;
  ctx.beginPath();
  ctx.roundRect(padX, padY, w, h, radius);
  ctx.fill();
  ctx.stroke();

  ctx.shadowBlur = 0;

  // Measure text to center dot + text nicely
  ctx.font = '700 24px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  const textWidth = ctx.measureText(label).width;
  const dotRadius = 7;
  const gap = 12;
  const totalWidth = dotRadius * 2 + gap + textWidth;
  const startX = (canvas.width - totalWidth) / 2;
  const centerY = canvas.height / 2;

  // Accent dot
  ctx.fillStyle = accentColor;
  ctx.beginPath();
  ctx.arc(startX + dotRadius, centerY, dotRadius, 0, Math.PI * 2);
  ctx.fill();

  // Label text
  ctx.fillStyle = "#f8fafc";
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.fillText(label, startX + dotRadius * 2 + gap, centerY + 1);

  return canvas;
}

export function StatusBadge3D({
  label,
  accentColor,
  stateColor,
  urgent,
  position = [0, 1.92, 0.2],
}: StatusBadge3DProps) {
  const texture = useMemo(() => {
    const canvas = drawBadgeCanvas(label, accentColor, stateColor, urgent);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }, [label, accentColor, stateColor, urgent]);

  useEffect(() => {
    return () => {
      texture.dispose();
    };
  }, [texture]);

  return (
    <sprite position={position} scale={[1.38, 0.26, 1]} renderOrder={10}>
      <spriteMaterial map={texture} transparent depthTest={false} />
    </sprite>
  );
}
