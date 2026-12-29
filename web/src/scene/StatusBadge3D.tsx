import { useEffect, useMemo } from "react";
import * as THREE from "three";

interface StatusBadge3DProps {
  label: string;
  subtitle?: string;
  accentColor: string;
  stateColor: string;
  urgent: boolean;
  position?: [number, number, number];
}

function truncateLabel(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars - 1)}…`;
}

function drawBadgeCanvas(
  label: string,
  subtitle: string | undefined,
  accentColor: string,
  stateColor: string,
  urgent: boolean
): HTMLCanvasElement {
  const hasSubtitle = Boolean(subtitle && subtitle.trim().length > 0);
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = hasSubtitle ? 132 : 96;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;

  const padX = 16;
  const padY = 12;
  const w = canvas.width - padX * 2;
  const h = canvas.height - padY * 2;
  const radius = hasSubtitle ? 28 : h / 2;

  ctx.clearRect(0, 0, canvas.width, canvas.height);

  if (urgent) {
    ctx.shadowColor = stateColor;
    ctx.shadowBlur = 16;
  }

  ctx.fillStyle = "rgba(15, 23, 42, 0.92)";
  ctx.strokeStyle = stateColor;
  ctx.lineWidth = urgent ? 4 : 2.5;
  ctx.beginPath();
  ctx.roundRect(padX, padY, w, h, radius);
  ctx.fill();
  ctx.stroke();

  ctx.shadowBlur = 0;

  ctx.font =
    '700 24px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  const mainText = truncateLabel(label, 28);
  const textWidth = ctx.measureText(mainText).width;
  const dotRadius = 7;
  const gap = 12;
  const totalWidth = dotRadius * 2 + gap + textWidth;
  const startX = (canvas.width - totalWidth) / 2;
  const topLineY = hasSubtitle ? 48 : canvas.height / 2;

  ctx.fillStyle = accentColor;
  ctx.beginPath();
  ctx.arc(startX + dotRadius, topLineY, dotRadius, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = "#f8fafc";
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.fillText(mainText, startX + dotRadius * 2 + gap, topLineY + 1);

  if (hasSubtitle && subtitle) {
    ctx.font =
      '500 19px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
    ctx.fillStyle = "#cbd5e1";
    ctx.textAlign = "center";
    ctx.fillText(truncateLabel(subtitle, 34), canvas.width / 2, 88);
  }

  return canvas;
}

export function StatusBadge3D({
  label,
  subtitle,
  accentColor,
  stateColor,
  urgent,
  position = [0, 1.88, 0],
}: StatusBadge3DProps) {
  const hasSubtitle = Boolean(subtitle && subtitle.trim().length > 0);
  const texture = useMemo(() => {
    const canvas = drawBadgeCanvas(label, subtitle, accentColor, stateColor, urgent);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }, [label, subtitle, accentColor, stateColor, urgent]);

  useEffect(() => {
    return () => {
      texture.dispose();
    };
  }, [texture]);

  return (
    <sprite
      position={position}
      scale={hasSubtitle ? [1.46, 0.37, 1] : [1.38, 0.26, 1]}
      renderOrder={10}
    >
      <spriteMaterial map={texture} transparent depthTest={false} />
    </sprite>
  );
}
