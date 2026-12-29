import * as THREE from "three";
import { AGENT_ACCENT, STATE_COLOR, type ActivityState } from "../types";
import type { StateGroup } from "./agentGroups";
import type { BoardRow, WallBoardModel } from "./wallBoardModel";

const WIDTH = 1280;
const HEIGHT = 454;
const HEADER_HEIGHT = 88;
const ROW_HEIGHT = 80;
const FONT = "Inter, system-ui, sans-serif";
const ANISOTROPY = 8;

/** Left edge and width of each column. The trailing column is aligned to its right edge. */
const COLUMNS = {
  icon: { x: 36, width: 40 },
  name: { x: 88, width: 330 },
  repo: { x: 440, width: 260 },
  state: { x: 724, width: 390 },
  trailing: { x: 1130, width: 114 },
};

const GROUP_STYLE: Record<StateGroup, { label: string; icon: string; color: string }> = {
  approval: { label: "NEEDS APPROVAL", icon: "!", color: STATE_COLOR.waiting_approval },
  error: { label: "ERROR", icon: "✕", color: STATE_COLOR.error },
  working: { label: "WORKING", icon: "●", color: "#22c55e" },
  idle: { label: "IDLE", icon: "○", color: "#94a3b8" },
  offline: { label: "OFFLINE", icon: "○", color: STATE_COLOR.offline },
};

export function createWallBoardTexture(board: WallBoardModel): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#0f172a";
    ctx.fillRect(0, 0, WIDTH, HEIGHT);
    if (board.rows.length === 0) {
      drawEmpty(ctx);
    } else {
      drawHeader(ctx, board);
      board.rows.forEach((row, index) => drawRow(ctx, row, HEADER_HEIGHT + index * ROW_HEIGHT));
      drawHiddenCount(ctx, board.hiddenCount);
    }
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  // The default camera sees the board at an angle.
  texture.anisotropy = ANISOTROPY;
  return texture;
}

function drawEmpty(ctx: CanvasRenderingContext2D) {
  ctx.fillStyle = "#94a3b8";
  ctx.font = `600 52px ${FONT}`;
  ctx.textAlign = "center";
  ctx.fillText("No agents running", WIDTH / 2, HEIGHT / 2);
}

function drawHeader(ctx: CanvasRenderingContext2D, board: WallBoardModel) {
  const mostUrgent = board.counts[0].group;
  const isAlert = mostUrgent === "approval" || mostUrgent === "error";
  ctx.fillStyle = isAlert ? GROUP_STYLE[mostUrgent].color : "#1e293b";
  ctx.fillRect(0, 0, WIDTH, HEADER_HEIGHT);

  ctx.font = `800 38px ${FONT}`;
  ctx.textAlign = "left";
  let x = COLUMNS.icon.x;
  for (const { group, count } of board.counts) {
    const text = `${count} ${GROUP_STYLE[group].label}`;
    ctx.fillStyle = isAlert ? "#0f172a" : GROUP_STYLE[group].color;
    ctx.fillText(text, x, HEADER_HEIGHT / 2);
    x += ctx.measureText(text).width + 56;
  }
}

function drawRow(ctx: CanvasRenderingContext2D, row: BoardRow, top: number) {
  const middle = top + ROW_HEIGHT / 2;
  const { icon, color } = GROUP_STYLE[row.group];
  const isUrgent = row.group === "approval" || row.group === "error";

  if (isUrgent) {
    ctx.globalAlpha = 0.16;
    ctx.fillStyle = color;
    ctx.fillRect(0, top, WIDTH, ROW_HEIGHT);
    ctx.globalAlpha = 1;
  }
  ctx.fillStyle = "rgba(148, 163, 184, 0.2)";
  ctx.fillRect(0, top + ROW_HEIGHT - 2, WIDTH, 2);

  const cell = (column: keyof typeof COLUMNS, text: string, fill: string, weight: number) => {
    const { x, width } = COLUMNS[column];
    ctx.font = `${weight} 40px ${FONT}`;
    ctx.fillStyle = fill;
    ctx.textAlign = column === "trailing" ? "right" : "left";
    ctx.fillText(fitText(ctx, text, width), column === "trailing" ? x + width : x, middle);
  };
  cell("icon", icon, color, 800);
  cell("name", row.name, AGENT_ACCENT[row.agentKind], 700);
  cell("repo", row.repo, "#cbd5e1", 500);
  cell("state", stateLabel(row.state), STATE_COLOR[row.state], 700);
  cell("trailing", row.trailing, "#f1f5f9", 700);
}

function drawHiddenCount(ctx: CanvasRenderingContext2D, hiddenCount: number) {
  if (hiddenCount === 0) return;
  ctx.fillStyle = "#94a3b8";
  ctx.font = `600 32px ${FONT}`;
  ctx.textAlign = "right";
  const { x, width } = COLUMNS.trailing;
  ctx.fillText(`+${hiddenCount} more`, x + width, HEIGHT - 22);
}

function stateLabel(state: ActivityState): string {
  return state === "waiting_approval" ? GROUP_STYLE.approval.label : state.toUpperCase();
}

function fitText(ctx: CanvasRenderingContext2D, text: string, width: number): string {
  if (ctx.measureText(text).width <= width) return text;
  let short = text;
  while (short.length > 1 && ctx.measureText(`${short}…`).width > width) {
    short = short.slice(0, -1);
  }
  return `${short.trimEnd()}…`;
}
