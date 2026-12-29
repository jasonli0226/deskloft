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

function drawGlowingArcEye(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number
) {
  ctx.beginPath();
  ctx.ellipse(cx, cy + ry * 0.25, rx, ry, 0, Math.PI * 1.08, Math.PI * 1.92);
  ctx.lineWidth = 22;
  ctx.lineCap = "round";
  ctx.stroke();
}

function drawFace(expr: ExpressionKind): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 320;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;

  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#ffffff";
  ctx.strokeStyle = "#ffffff";
  ctx.shadowColor = "rgba(255, 255, 255, 0.92)";
  ctx.shadowBlur = 18;

  const lx = 178;
  const rx = 334;
  const ey = 148;

  switch (expr) {
    case "happy_work": {
      // Cute happy crescent eyes + cheerful little smile
      drawGlowingArcEye(ctx, lx, ey, 34, 24);
      drawGlowingArcEye(ctx, rx, ey, 34, 24);
      ctx.beginPath();
      ctx.arc(256, 198, 28, Math.PI * 0.14, Math.PI * 0.86);
      ctx.lineWidth = 14;
      ctx.lineCap = "round";
      ctx.stroke();
      break;
    }
    case "excited": {
      // Reference red-buddy style: joyful crescent eyes + big glowing D-smile
      drawGlowingArcEye(ctx, lx, ey - 10, 36, 26);
      drawGlowingArcEye(ctx, rx, ey - 10, 36, 26);
      ctx.beginPath();
      ctx.moveTo(192, 184);
      ctx.quadraticCurveTo(256, 210, 320, 184);
      ctx.quadraticCurveTo(308, 266, 256, 266);
      ctx.quadraticCurveTo(204, 266, 192, 184);
      ctx.closePath();
      ctx.fill();
      break;
    }
    case "curious": {
      // Big bright oval eyes looking slightly forward/sideways + cute o mouth
      ctx.beginPath();
      ctx.ellipse(lx, ey, 26, 34, 0, 0, Math.PI * 2);
      ctx.ellipse(rx, ey, 26, 34, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(256, 216, 12, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case "thinking": {
      // Cute upward-glancing oval eyes + tiny thoughtful dash mouth
      ctx.beginPath();
      ctx.ellipse(lx + 6, ey - 8, 22, 28, -0.1, 0, Math.PI * 2);
      ctx.ellipse(rx + 6, ey - 8, 22, 28, -0.1, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(240, 214);
      ctx.quadraticCurveTo(256, 206, 274, 214);
      ctx.lineWidth = 12;
      ctx.lineCap = "round";
      ctx.stroke();
      break;
    }
    case "terminal": {
      // Cool focused > < eyes + grin
      ctx.lineWidth = 18;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.beginPath();
      ctx.moveTo(lx - 22, ey - 20);
      ctx.lineTo(lx + 18, ey);
      ctx.lineTo(lx - 22, ey + 20);
      ctx.moveTo(rx + 22, ey - 20);
      ctx.lineTo(rx - 18, ey);
      ctx.lineTo(rx + 22, ey + 20);
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(256, 202, 26, Math.PI * 0.12, Math.PI * 0.88);
      ctx.lineWidth = 13;
      ctx.stroke();
      break;
    }
    case "dizzy": {
      // Cute X X eyes + wavy worried mouth
      ctx.lineWidth = 16;
      ctx.lineCap = "round";
      const d = 22;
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

      ctx.beginPath();
      ctx.moveTo(212, 226);
      ctx.quadraticCurveTo(234, 206, 256, 222);
      ctx.quadraticCurveTo(278, 238, 300, 218);
      ctx.lineWidth = 12;
      ctx.stroke();
      break;
    }
    case "blink": {
      // Quick closed horizontal blink lines
      ctx.lineWidth = 14;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(lx - 28, ey + 4);
      ctx.lineTo(lx + 28, ey + 4);
      ctx.moveTo(rx - 28, ey + 4);
      ctx.lineTo(rx + 28, ey + 4);
      ctx.stroke();
      break;
    }
    case "sleeping": {
      // Peaceful downward-curved closed eyes + cute round snoring 'o' mouth
      ctx.lineWidth = 20;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.ellipse(lx, ey + 6, 34, 18, 0, Math.PI * 0.12, Math.PI * 0.88);
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(rx, ey + 6, 34, 18, 0, Math.PI * 0.12, Math.PI * 0.88);
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(260, 218, 16, 0, Math.PI * 2);
      ctx.lineWidth = 11;
      ctx.stroke();
      break;
    }
    case "phone": {
      // Focused downward-glancing bright oval eyes + tiny amused smile
      ctx.beginPath();
      ctx.ellipse(lx, ey + 14, 24, 29, 0, 0, Math.PI * 2);
      ctx.ellipse(rx, ey + 14, 24, 29, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.beginPath();
      ctx.arc(256, 208, 22, Math.PI * 0.18, Math.PI * 0.82);
      ctx.lineWidth = 12;
      ctx.lineCap = "round";
      ctx.stroke();
      break;
    }
    case "cozy_sip": {
      // Warm contented crescent eyes + gentle relaxed smile
      drawGlowingArcEye(ctx, lx, ey + 4, 34, 22);
      drawGlowingArcEye(ctx, rx, ey + 4, 34, 22);
      ctx.beginPath();
      ctx.arc(256, 204, 20, Math.PI * 0.18, Math.PI * 0.82);
      ctx.lineWidth = 12;
      ctx.lineCap = "round";
      ctx.stroke();
      break;
    }
    case "vibing": {
      // Joyful musical crescent eyes + playful whistling/humming mouth
      drawGlowingArcEye(ctx, lx, ey - 2, 34, 24);
      drawGlowingArcEye(ctx, rx, ey - 2, 34, 24);
      ctx.beginPath();
      ctx.ellipse(264, 214, 14, 12, 0, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case "yawn": {
      // Cozy squinted eyes + wide sleepy yawn
      drawGlowingArcEye(ctx, lx, ey - 8, 34, 20);
      drawGlowingArcEye(ctx, rx, ey - 8, 34, 20);
      ctx.beginPath();
      ctx.ellipse(256, 220, 26, 36, 0, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case "sleepy":
    default: {
      // Reference blue-buddy style: cozy relaxed crescent eyes
      drawGlowingArcEye(ctx, lx, ey + 8, 34, 20);
      drawGlowingArcEye(ctx, rx, ey + 8, 34, 20);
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
