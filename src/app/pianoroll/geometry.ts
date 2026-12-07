/** Piano Roll coordinates: pitch rows, tick columns, and the fixed key column and ruler. */
import { BAR_TICKS, PITCH_MAX, PPQ, STEP_TICKS, SCALES, type ProjectKey } from "../../../shared/schema";
import type { Note } from "../../../shared/schema";

/** Row (key) height: default and limits for the Piano Roll's vertical zoom. */
export const ROW_H = 14;
export const ROW_H_KEY = "dawble:pianoroll:rowHeight";
export const ROW_H_MIN = 8;
export const ROW_H_MAX = 32;
/** Taller than this, every key is labelled with its note name; shorter, only the C's. */
export const LABEL_ALL_ROW_H = 12;
export const KEYS_W = 56;
export const RULER_H = 20;
export const contentHeight = (rowH: number) => (PITCH_MAX + 1) * rowH;
/** Within this many pixels of a note's right edge, dragging resizes it. */
/** (10 px since 30 Nov 2026: 6 px was too fine to grab; the owner found the editors "tiny and hard to use".) */
export const RESIZE_PX = 10;

/**
 * Snap sizes, FL Studio's names and order. A step is a 16th note; "1/3 step" and "1/6 beat" are
 * triplets, used for hi-hat rolls. FL's "1/4 beat" is left out: here it equals Step.
 * "Line" (FL's default) has no fixed size: it snaps to the finest grid line on screen, so the
 * grid always shows where things will land (owner, 30 Nov 2026: "the grids … don't reflect what
 * was selected"). Its `ticks` is 0; `resolveSnap` turns it into a size for the current zoom.
 */
export const SNAPS = [
  { label: "Line", ticks: 0 },
  { label: "(none)", ticks: 1 },
  { label: "1/6 step", ticks: STEP_TICKS / 6 },
  { label: "1/4 step", ticks: STEP_TICKS / 4 },
  { label: "1/3 step", ticks: STEP_TICKS / 3 },
  { label: "1/2 step", ticks: STEP_TICKS / 2 },
  { label: "Step", ticks: STEP_TICKS },
  { label: "1/6 beat", ticks: PPQ / 6 },
  { label: "1/3 beat", ticks: PPQ / 3 },
  { label: "1/2 beat", ticks: PPQ / 2 },
  { label: "Beat", ticks: PPQ },
  { label: "Bar", ticks: BAR_TICKS },
] as const;
export const DEFAULT_SNAP = SNAPS.findIndex((s) => s.label === "Line");

/** Lines closer than this are dropped, finest first, so zooming out never turns the grid into a smear. */
export const MIN_LINE_PX = 6;
/** "Line" snap uses the finest line at least this far apart, so a click can land between lines. */
export const LINE_SNAP_PX = 10;
/** Finer than a step, "Line" waits until the lines are this far apart (zoomed well in), as FL does. */
export const LINE_SUBSTEP_PX = 40;
/** Musical sizes the grid and "Line" snap choose from, finest first. */
const GRID_SIZES = [STEP_TICKS / 4, STEP_TICKS / 2, STEP_TICKS, PPQ, BAR_TICKS, 4 * BAR_TICKS, 16 * BAR_TICKS];

/** "Line" snap's size at this zoom: the finest musical grid line at least LINE_SNAP_PX apart. */
export const lineUnit = (px: number) =>
  GRID_SIZES.find((t) => t * px >= (t < STEP_TICKS ? LINE_SUBSTEP_PX : LINE_SNAP_PX)) ?? GRID_SIZES[GRID_SIZES.length - 1]!;

/** The snap in ticks: the chosen size, or for "Line" the visible grid's size. */
export const resolveSnap = (ticks: number, px: number) => (ticks > 0 ? ticks : lineUnit(px));

/**
 * The grid's finest line: the snap itself, so every line is a place things land (Beat snap shows
 * beats, Bar snap bars). With no snap, steps. When the snap is too fine for the zoom, the next
 * coarser size that still lines up with it (a multiple of it) is drawn instead.
 */
export const gridUnit = (snap: number, px: number) => {
  const fine = snap > 1 ? snap : STEP_TICKS;
  if (fine * px >= MIN_LINE_PX) return fine;
  return GRID_SIZES.find((t) => t > fine && t % fine === 0 && t * px >= MIN_LINE_PX) ?? GRID_SIZES.find((t) => t * px >= MIN_LINE_PX) ?? 16 * BAR_TICKS;
};

/**
 * Snapping a dragged item: its edge (`edge`, the start when moving, the end when resizing) lands
 * on the grid, as in FL, instead of moving by whole snaps from wherever it was. An item that was
 * off the grid lands on it again. Returns the change to apply.
 */
export const snapEdgeDelta = (edge: number, raw: number, snap: number) => Math.round((edge + raw) / snap) * snap - edge;

export interface View {
  /** Pixels per tick. */
  readonly px: number;
  readonly scrollLeft: number;
  readonly scrollTop: number;
  readonly width: number;
  readonly height: number;
  /** Row height in pixels (vertical zoom). */
  readonly rowH: number;
}

export const xOfTick = (v: View, tick: number) => KEYS_W + tick * v.px - v.scrollLeft;
export const tickOfX = (v: View, x: number) => (x - KEYS_W + v.scrollLeft) / v.px;
export const yOfPitch = (v: View, pitch: number) => RULER_H + (PITCH_MAX - pitch) * v.rowH - v.scrollTop;
export const pitchOfY = (v: View, y: number) =>
  PITCH_MAX - Math.floor((y - RULER_H + v.scrollTop) / v.rowH);

export const isBlackKey = (pitch: number) => [1, 3, 6, 8, 10].includes(((pitch % 12) + 12) % 12);

export { pitchName } from "../../../shared/schema";

export const snapDown = (tick: number, snap: number) => Math.floor(tick / snap) * snap;
export const snapRound = (tick: number, snap: number) => Math.round(tick / snap) * snap;

/** bar.beat.sixteenth, 1-based, e.g. "2.3.1". */
export const positionLabel = (tick: number) => {
  const bar = Math.floor(tick / BAR_TICKS) + 1;
  const beat = Math.floor((tick % BAR_TICKS) / PPQ) + 1;
  const six = Math.floor((tick % PPQ) / STEP_TICKS) + 1;
  return `${bar}.${beat}.${six}`;
};

/** A step note's tab (FL): this wide at any zoom, centred on its step's grid line. */
export const STEP_TAB_PX = 7;

export const noteRect = (v: View, n: Note) => ({
  x: n.step ? xOfTick(v, n.tick) - STEP_TAB_PX / 2 : xOfTick(v, n.tick),
  y: yOfPitch(v, n.pitch),
  w: n.step ? STEP_TAB_PX : Math.max(3, n.len * v.px),
  h: v.rowH,
});

/**
 * The nearest pitch in the project's key (FL's snap to scale); a tie goes down. Without a key,
 * the pitch as it is.
 */
export function snapToScale(pitch: number, key: ProjectKey | null): number {
  if (!key) return pitch;
  const steps = SCALES.find((s) => s.id === key.scale)?.steps ?? [];
  const inKey = (p: number) => (steps as readonly number[]).includes((((p - key.root) % 12) + 12) % 12);
  for (let d = 0; d <= 6; d++) {
    if (pitch - d >= 0 && inKey(pitch - d)) return pitch - d;
    if (pitch + d <= 127 && inKey(pitch + d)) return pitch + d;
  }
  return pitch;
}
