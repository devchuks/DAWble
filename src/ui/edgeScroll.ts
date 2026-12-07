/**
 * Scrolling while dragging near an editor's edge, as FL Studio does it: nothing happens while
 * the pointer is inside the grid, so a note follows the mouse exactly; once the pointer goes past
 * an edge the view scrolls, slowly at first and faster the further out it goes.
 *
 * Before 28 Nov 2026 scrolling started 28 px inside each edge at up to 18 px a frame. In a short
 * Piano Roll (79 px of grid at a 720 px tall window) those zones covered most of the grid, so a
 * note dragged three rows jumped 18 semitones, and one held near the top ran up to the top note.
 */

/** How far past the edge (px) the speed reaches its maximum. */
const RAMP_PX = 80;
/** Speed just past the edge, as a share of the maximum. */
const START = 0.08;

/**
 * Scroll per frame along one axis for a pointer at `pos`, where the grid spans 0..`size`:
 * 0 inside, negative before the start, positive after the end, at most `max` either way.
 */
export function edgeSpeed(pos: number, size: number, max: number): number {
  const past = pos < 0 ? -pos : pos > size ? pos - size : 0;
  if (!past) return 0;
  const speed = max * Math.min(1, START + (1 - START) * (past / RAMP_PX));
  return pos < 0 ? -speed : speed;
}
