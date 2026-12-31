/** The tab that a key moves the focus to, or `null` if the key does something else. */
export function tabForKey(key: string, current: number, count: number): number | null {
  if (current < 0) return null;
  if (key === "ArrowRight") return (current + 1) % count;
  if (key === "ArrowLeft") return (current - 1 + count) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}

const RESIZE_STEP = 20;

/** The width that a key on the resize handle asks for. The handle is on the left edge. */
export function widthForKey(
  key: string,
  width: number,
  limits: { min: number; max: number }
): number | null {
  if (key === "ArrowLeft") return Math.min(limits.max, width + RESIZE_STEP);
  if (key === "ArrowRight") return Math.max(limits.min, width - RESIZE_STEP);
  if (key === "Home") return limits.min;
  if (key === "End") return limits.max;
  return null;
}
