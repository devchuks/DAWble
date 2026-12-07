/**
 * Moving a group of notes or clips: the whole group moves by the largest amount it can all make
 * together, so it stops at an edge instead of piling up there (each item clamped on its own used
 * to stack notes on tick 0 or one pitch: cross-check finding 13). Unit-tested in groupMove.test.ts.
 */

/** `d`, limited so every one of `values` + d stays within [min, max]. */
export function groupLimit(d: number, values: readonly number[], min: number, max: number): number {
  if (!values.length) return d;
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of values) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return Math.max(min - lo, Math.min(max - hi, d));
}
