/** Finds places on the screen for the labels of sub-agents, so that all of them can be read. */

export interface PlacedLabel {
  id: string;
  /** Labels of the same desk never cover each other. */
  desk: string;
  /** Labels of main agents stay where they are, and the others make way. */
  fixed: boolean;
  /** Point above the agent, in pixels, where the middle of the label's lower edge belongs. */
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Offset {
  x: number;
  y: number;
}

export interface Viewport {
  width: number;
  height: number;
}

interface Box {
  desk: string;
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export const LABEL_GAP = 4;
/** Distance of the pole between label and agent from the round corners of the label. */
export const POLE_INSET = 14;
/** The top bar covers what is higher. */
const MIN_TOP = 64;

/** Costs are in pixels of upward movement. */
const SIDEWAYS_COST = 0.4;
const FOREIGN_OVERLAP_COST = 60;
const OUTSIDE_COST = 1000;

/**
 * How far each label moves from its point. Labels move up, and sideways only as far as they stay
 * over their agent.
 */
export function placeLabels(
  labels: readonly PlacedLabel[],
  viewport: Viewport
): Map<string, Offset> {
  const offsets = new Map<string, Offset>();
  const taken: Box[] = [];
  for (const label of labels) {
    if (!label.fixed) continue;
    offsets.set(label.id, { x: 0, y: 0 });
    taken.push(boxAt(label, 0, 0));
  }

  // From the front to the back, so that agents further away get the higher labels.
  const movable = labels
    .filter((label) => !label.fixed)
    .sort((a, b) => b.y - a.y || a.x - b.x || (a.id < b.id ? -1 : 1));
  for (const label of movable) {
    const offset = bestOffset(label, taken, viewport);
    offsets.set(label.id, offset);
    taken.push(boxAt(label, offset.x, offset.y));
  }
  return offsets;
}

function bestOffset(label: PlacedLabel, taken: Box[], viewport: Viewport): Offset {
  const own = taken.filter((box) => box.desk === label.desk);
  const foreign = taken.filter((box) => box.desk !== label.desk);
  let best: Offset = { x: 0, y: 0 };
  let bestCost = Infinity;
  // The place above all labels of the desk is always free, so there is always a result.
  for (const y of upwardOffsets(label, taken)) {
    for (const x of sidewaysOffsets(label, own)) {
      const cost = -y + Math.abs(x) * SIDEWAYS_COST;
      if (cost >= bestCost) continue;
      const box = boxAt(label, x, y);
      if (own.some((other) => overlap(box, other))) continue;
      const total =
        cost +
        foreign.filter((other) => overlap(box, other)).length * FOREIGN_OVERLAP_COST +
        outsideCost(box, viewport);
      if (total < bestCost) {
        best = { x, y };
        bestCost = total;
      }
    }
  }
  return best;
}

/** Stay, or go directly above one of the other labels. */
function upwardOffsets(label: PlacedLabel, taken: Box[]): number[] {
  return [0, ...taken.map((box) => box.top - LABEL_GAP - label.y).filter((y) => y < 0)];
}

/** Stay, go directly next to a label of the same desk, or go as far as the pole allows. */
function sidewaysOffsets(label: PlacedLabel, own: Box[]): number[] {
  const reach = Math.max(0, label.width / 2 - POLE_INSET);
  const left = label.x - label.width / 2;
  const right = label.x + label.width / 2;
  const besideOthers = own.flatMap((box) => [
    box.left - LABEL_GAP - right,
    box.right + LABEL_GAP - left,
  ]);
  return [0, -reach, reach, ...besideOthers.filter((x) => Math.abs(x) <= reach)];
}

function outsideCost(box: Box, viewport: Viewport): number {
  const outside =
    Math.max(0, -box.left) + Math.max(0, box.right - viewport.width) + Math.max(0, MIN_TOP - box.top);
  return outside > 0 ? OUTSIDE_COST + outside : 0;
}

function boxAt(label: PlacedLabel, x: number, y: number): Box {
  const left = label.x + x - label.width / 2;
  const bottom = label.y + y;
  return { desk: label.desk, left, right: left + label.width, top: bottom - label.height, bottom };
}

/** Labels directly next to each other, at the distance of the gap, do not overlap. */
function overlap(a: Box, b: Box): boolean {
  const gap = LABEL_GAP - 0.5;
  return (
    a.left < b.right + gap &&
    b.left < a.right + gap &&
    a.top < b.bottom + gap &&
    b.top < a.bottom + gap
  );
}
