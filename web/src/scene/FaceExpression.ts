import * as THREE from "three";
import type { ActivityState } from "../types";
import {
  idleActivityExpression,
  type IdleActivity,
  type IdleExpressionKind,
} from "./idleActivity";

export type ExpressionKind =
  | "happy_work"
  | "curious"
  | "thinking"
  | "terminal"
  | "excited"
  | "dizzy"
  | IdleExpressionKind;

export function stateToExpression(
  state: ActivityState,
  blinking: boolean,
  idleActivity?: IdleActivity,
  isYawning = false
): ExpressionKind {
  if (state === "idle" && idleActivity) {
    return idleActivityExpression(idleActivity, blinking, isYawning);
  }
  if (blinking && state !== "error" && state !== "idle") {
    return "blink";
  }
  switch (state) {
    case "coding":
      return "happy_work";
    case "reading":
    case "browsing":
      return "curious";
    case "thinking":
      return "thinking";
    case "terminal":
      return "terminal";
    case "waiting_approval":
      return "excited";
    case "error":
      return "dizzy";
    case "idle":
    case "offline":
    default:
      return "sleepy";
  }
}

const textureCache = new Map<ExpressionKind, THREE.CanvasTexture>();

const EYE_COLOR = "#261916";
const BROW_COLOR = "#4a2e22";
const MOUTH_LINE = "#6b3a2c";
const MOUTH_FILL = "#f27a8e";
const BLUSH_INNER = "rgba(244, 134, 122, 0.34)";
const BLUSH_MID = "rgba(244, 134, 122, 0.12)";
const BLUSH_OUTER = "rgba(244, 134, 122, 0)";

function drawSoftBlush(
  ctx: CanvasRenderingContext2D,
  lx: number,
  rx: number,
  cy: number,
  intensity = 1
) {
  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, intensity));
  for (const cx of [lx - 48, rx + 48]) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(1.45, 0.88);
    const grad = ctx.createRadialGradient(0, 0, 8, 0, 0, 48);
    grad.addColorStop(0, BLUSH_INNER);
    grad.addColorStop(0.5, BLUSH_MID);
    grad.addColorStop(1, BLUSH_OUTER);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(0, 0, 48, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  ctx.restore();
}

/**
 * Clean Nintendo / Animal Crossing style eye:
 * crisp dark warm-espresso vertical oval with a tiny subtle specular dot.
 */
function drawNintendoEye(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  gazeX = 0,
  gazeY = 0
) {
  const ex = cx + gazeX;
  const ey = cy + gazeY;

  ctx.save();
  ctx.fillStyle = EYE_COLOR;
  ctx.beginPath();
  ctx.ellipse(ex, ey, rx, ry, 0, 0, Math.PI * 2);
  ctx.fill();

  // Subtle Nintendo Switch glossy dot highlight
  ctx.fillStyle = "rgba(255, 255, 255, 0.92)";
  ctx.beginPath();
  ctx.arc(ex - rx * 0.28, ey - ry * 0.34, Math.min(rx, ry) * 0.24, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawBrow(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  width: number,
  tilt = 0
) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(tilt);
  ctx.strokeStyle = BROW_COLOR;
  ctx.lineWidth = 9;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(-width * 0.5, 2);
  ctx.quadraticCurveTo(0, -5, width * 0.5, 2);
  ctx.stroke();
  ctx.restore();
}

function drawHappyArcEye(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number
) {
  ctx.save();
  ctx.strokeStyle = EYE_COLOR;
  ctx.lineWidth = 14;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.ellipse(cx, cy + ry * 0.22, rx, ry, 0, Math.PI * 1.12, Math.PI * 1.88);
  ctx.stroke();
  ctx.restore();
}

function drawGentleSmile(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius = 22
) {
  ctx.save();
  ctx.strokeStyle = MOUTH_LINE;
  ctx.lineWidth = 9.5;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.arc(cx, cy - radius * 0.45, radius, Math.PI * 0.2, Math.PI * 0.8);
  ctx.stroke();
  ctx.restore();
}

function drawFace(expr: ExpressionKind): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 320;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;

  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const lx = 154;
  const rx = 358;
  const ey = 148;
  const browY = ey - 68;
  const blushY = ey + 62;
  const mouthY = 234;

  switch (expr) {
    case "happy_work": {
      drawSoftBlush(ctx, lx, rx, blushY, 0.9);
      drawBrow(ctx, lx, browY, 38, -0.06);
      drawBrow(ctx, rx, browY, 38, 0.06);
      drawNintendoEye(ctx, lx, ey, 35, 48);
      drawNintendoEye(ctx, rx, ey, 35, 48);
      drawGentleSmile(ctx, 256, mouthY, 23);
      break;
    }
    case "excited": {
      drawSoftBlush(ctx, lx, rx, blushY, 1.0);
      drawBrow(ctx, lx, browY - 8, 38, -0.14);
      drawBrow(ctx, rx, browY - 8, 38, 0.14);
      drawHappyArcEye(ctx, lx, ey - 4, 42, 30);
      drawHappyArcEye(ctx, rx, ey - 4, 42, 30);

      ctx.beginPath();
      ctx.moveTo(216, mouthY - 14);
      ctx.quadraticCurveTo(256, mouthY - 2, 296, mouthY - 14);
      ctx.quadraticCurveTo(288, mouthY + 28, 256, mouthY + 28);
      ctx.quadraticCurveTo(224, mouthY + 28, 216, mouthY - 14);
      ctx.closePath();
      ctx.fillStyle = MOUTH_LINE;
      ctx.fill();

      ctx.save();
      ctx.clip();
      ctx.fillStyle = MOUTH_FILL;
      ctx.beginPath();
      ctx.ellipse(256, mouthY + 24, 28, 16, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      break;
    }
    case "curious": {
      drawSoftBlush(ctx, lx, rx, blushY, 0.85);
      drawBrow(ctx, lx, browY - 6, 38, -0.08);
      drawBrow(ctx, rx, browY - 6, 38, 0.08);
      drawNintendoEye(ctx, lx, ey, 37, 51, 5, -1);
      drawNintendoEye(ctx, rx, ey, 37, 51, 5, -1);
      ctx.fillStyle = MOUTH_FILL;
      ctx.strokeStyle = MOUTH_LINE;
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.ellipse(256, mouthY + 2, 12, 14, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      break;
    }
    case "thinking": {
      drawSoftBlush(ctx, lx, rx, blushY, 0.75);
      drawBrow(ctx, lx, browY - 8, 38, -0.14);
      drawBrow(ctx, rx, browY + 2, 38, -0.06);
      drawNintendoEye(ctx, lx, ey - 2, 34, 46, 8, -7);
      drawNintendoEye(ctx, rx, ey - 2, 34, 46, 8, -7);
      ctx.strokeStyle = MOUTH_LINE;
      ctx.lineWidth = 9;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(240, mouthY + 2);
      ctx.quadraticCurveTo(256, mouthY - 5, 272, mouthY + 2);
      ctx.stroke();
      break;
    }
    case "terminal": {
      drawSoftBlush(ctx, lx, rx, blushY, 0.85);
      ctx.strokeStyle = EYE_COLOR;
      ctx.lineWidth = 15;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.beginPath();
      ctx.moveTo(lx - 26, ey - 24);
      ctx.lineTo(lx + 22, ey);
      ctx.lineTo(lx - 26, ey + 24);
      ctx.moveTo(rx + 26, ey - 24);
      ctx.lineTo(rx - 22, ey);
      ctx.lineTo(rx + 26, ey + 24);
      ctx.stroke();
      drawGentleSmile(ctx, 256, mouthY, 22);
      break;
    }
    case "dizzy": {
      drawSoftBlush(ctx, lx, rx, blushY, 0.8);
      ctx.strokeStyle = EYE_COLOR;
      ctx.lineWidth = 15;
      ctx.lineCap = "round";
      const d = 26;
      ctx.beginPath();
      ctx.moveTo(lx - d, ey - d);
      ctx.lineTo(lx + d, ey + d);
      ctx.moveTo(lx + d, ey - d);
      ctx.lineTo(lx - d, ey + d);
      ctx.moveTo(rx - d, ey - d);
      ctx.lineTo(rx + d, ey + d);
      ctx.moveTo(rx + d, ey - d);
      ctx.lineTo(rx - d, ey + d);
      ctx.stroke();

      ctx.strokeStyle = MOUTH_LINE;
      ctx.lineWidth = 9;
      ctx.beginPath();
      ctx.moveTo(222, mouthY + 4);
      ctx.quadraticCurveTo(239, mouthY - 10, 256, mouthY + 2);
      ctx.quadraticCurveTo(273, mouthY + 14, 290, mouthY);
      ctx.stroke();
      break;
    }
    case "blink": {
      drawSoftBlush(ctx, lx, rx, blushY, 0.85);
      drawBrow(ctx, lx, browY + 4, 38, -0.04);
      drawBrow(ctx, rx, browY + 4, 38, 0.04);
      ctx.strokeStyle = EYE_COLOR;
      ctx.lineWidth = 13;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.ellipse(lx, ey + 8, 38, 12, 0, Math.PI * 1.08, Math.PI * 1.92);
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(rx, ey + 8, 38, 12, 0, Math.PI * 1.08, Math.PI * 1.92);
      ctx.stroke();
      drawGentleSmile(ctx, 256, mouthY, 21);
      break;
    }
    case "sleeping": {
      drawSoftBlush(ctx, lx, rx, blushY, 0.85);
      ctx.strokeStyle = EYE_COLOR;
      ctx.lineWidth = 14;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.ellipse(lx, ey + 10, 38, 16, 0, Math.PI * 0.12, Math.PI * 0.88);
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(rx, ey + 10, 38, 16, 0, Math.PI * 0.12, Math.PI * 0.88);
      ctx.stroke();

      ctx.strokeStyle = MOUTH_LINE;
      ctx.lineWidth = 8;
      ctx.beginPath();
      ctx.arc(258, mouthY + 2, 11, 0, Math.PI * 2);
      ctx.stroke();
      break;
    }
    case "phone": {
      drawSoftBlush(ctx, lx, rx, blushY, 0.85);
      drawBrow(ctx, lx, browY + 4, 36, -0.04);
      drawBrow(ctx, rx, browY + 4, 36, 0.04);
      drawNintendoEye(ctx, lx, ey + 6, 34, 45, 0, 6);
      drawNintendoEye(ctx, rx, ey + 6, 34, 45, 0, 6);
      drawGentleSmile(ctx, 256, mouthY, 20);
      break;
    }
    case "cozy_sip": {
      drawSoftBlush(ctx, lx, rx, blushY, 1.0);
      drawHappyArcEye(ctx, lx, ey + 4, 40, 24);
      drawHappyArcEye(ctx, rx, ey + 4, 40, 24);
      drawGentleSmile(ctx, 256, mouthY, 20);
      break;
    }
    case "vibing": {
      drawSoftBlush(ctx, lx, rx, blushY, 0.95);
      drawHappyArcEye(ctx, lx, ey - 2, 40, 26);
      drawHappyArcEye(ctx, rx, ey - 2, 40, 26);
      ctx.fillStyle = MOUTH_FILL;
      ctx.strokeStyle = MOUTH_LINE;
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.ellipse(262, mouthY + 2, 12, 10, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      break;
    }
    case "yawn": {
      drawSoftBlush(ctx, lx, rx, blushY, 0.85);
      drawHappyArcEye(ctx, lx, ey - 6, 38, 22);
      drawHappyArcEye(ctx, rx, ey - 6, 38, 22);
      ctx.fillStyle = MOUTH_LINE;
      ctx.beginPath();
      ctx.ellipse(256, mouthY + 4, 22, 28, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = MOUTH_FILL;
      ctx.beginPath();
      ctx.ellipse(256, mouthY + 14, 14, 10, 0, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case "sleepy":
    default: {
      drawSoftBlush(ctx, lx, rx, blushY, 0.8);
      drawHappyArcEye(ctx, lx, ey + 8, 38, 22);
      drawHappyArcEye(ctx, rx, ey + 8, 38, 22);
      drawGentleSmile(ctx, 256, mouthY, 19);
      break;
    }
  }

  return canvas;
}

export function getFaceTexture(expr: ExpressionKind): THREE.CanvasTexture {
  const existing = textureCache.get(expr);
  if (existing) return existing;

  const canvas = drawFace(expr);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  textureCache.set(expr, tex);
  return tex;
}
