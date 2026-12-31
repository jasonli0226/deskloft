/** Below this width the Inspector is a sheet at the bottom. `index.css` has the same limit. */
const NARROW_BELOW = 900;

export function isNarrowScreen(viewportWidth: number): boolean {
  return viewportWidth < NARROW_BELOW;
}
