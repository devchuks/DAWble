/** Arrangement coordinates: track rows, tick columns, the track header column and the ruler. */
import { BAR_TICKS, TRACK_COUNT } from "../../../shared/schema";
import { SNAPS as PIANO_ROLL_SNAPS } from "../pianoroll/geometry";
export { resolveSnap, snapEdgeDelta } from "../pianoroll/geometry";

export const HEADER_W = 104;
export const RULER_H = 20;
/** Track height: default and limits for the vertical zoom (taller tracks: bigger clips to grab). */
export const TRACK_H = 40;
export const TRACK_HEIGHT_KEY = "dawble:layout:arrangementTrackH";
export const TRACK_H_MIN = 24;
export const TRACK_H_MAX = 120;
export const contentH = (trackH: number) => TRACK_COUNT * trackH;
/** Within this many pixels of a clip's right edge, dragging resizes it. */
/** Within this many pixels of a clip's edge, dragging resizes it (10 px: easy to grab). */
export const RESIZE_PX = 10;

/** Pixels per bar: default and limits. */
export const BAR_PX_DEFAULT = 48;
export const BAR_PX_MIN = 8;
export const BAR_PX_MAX = 480;

/** FL's snap list (the same as the Piano Roll's), "Line" by default as FL's Playlist: the grid shows where clips land. */
export const SNAPS = PIANO_ROLL_SNAPS;
export const DEFAULT_SNAP = SNAPS.findIndex((s) => s.label === "Line");

export interface View {
  /** Pixels per tick. */
  readonly px: number;
  readonly scrollLeft: number;
  readonly scrollTop: number;
  readonly width: number;
  readonly height: number;
  /** Track height in px. */
  readonly trackH: number;
}

export const xOfTick = (v: View, tick: number) => HEADER_W + tick * v.px - v.scrollLeft;
export const tickOfX = (v: View, x: number) => (x - HEADER_W + v.scrollLeft) / v.px;
export const yOfTrack = (v: View, track: number) => RULER_H + track * v.trackH - v.scrollTop;
export const trackOfY = (v: View, y: number) => Math.floor((y - RULER_H + v.scrollTop) / v.trackH);

export const snapDown = (tick: number, snap: number) => Math.floor(tick / snap) * snap;
export const snapRound = (tick: number, snap: number) => Math.round(tick / snap) * snap;

/** Bars shown: the song plus 8 empty bars to place into, at least 32. */
export const contentBars = (songTicks: number) => Math.max(32, Math.ceil(songTicks / BAR_TICKS) + 8);
