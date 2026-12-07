/**
 * Canvas drawing for the Piano Roll. Two layers: the grid (redrawn on scroll, zoom, resize or
 * length change) and the notes (redrawn when notes, selection or a gesture change). Colours are
 * read from tokens.css so the canvas follows the same palette as the rest of the UI.
 */
import { BAR_TICKS, CHANNEL_COLORS, PITCH_MAX, PPQ, SCALES, STEP_TICKS, type Note, type ProjectKey } from "../../../shared/schema";
import type { NoteEntry } from "../../../shared/doc";
import { PRESENCE_COLORS } from "../../../shared/presence";
import { drawPartnerCursor } from "../../ui/PartnerCursor";
import { crisp } from "../../ui/display";
import {
  KEYS_W,
  LABEL_ALL_ROW_H,
  MIN_LINE_PX,
  RULER_H,
  gridUnit,
  isBlackKey,
  noteRect,
  pitchName,
  xOfTick,
  yOfPitch,
  type View,
} from "./geometry";

export type Palette = Record<string, string>;

export function readPalette(): Palette {
  const css = getComputedStyle(document.documentElement);
  const names = [
    "n1", "n2", "n3", "n4", "n5", "n6", "n7", "n8", "n9", "n10", "n11", "n12", "signal-now",
    "key-white", "key-black", "key-white-text", "key-black-text", "overlay-shadow",
  ];
  const out: Palette = {};
  for (const n of names) out[n] = css.getPropertyValue(`--${n}`).trim();
  for (let c = 0; c < CHANNEL_COLORS; c++) out[`ch-${c}`] = css.getPropertyValue(`--ch-${c}`).trim();
  for (const c of PRESENCE_COLORS) out[c] = css.getPropertyValue(`--${c}`).trim();
  out.mono = css.getPropertyValue("--font-mono").trim();
  out.cond = css.getPropertyValue("--font-cond").trim();
  return out;
}

/** Sizes a canvas for the screen's pixel density and returns a context in CSS pixels. */
export function prepare(canvas: HTMLCanvasElement, v: View): CanvasRenderingContext2D {
  const dpr = window.devicePixelRatio || 1;
  const w = Math.round(v.width * dpr);
  const h = Math.round(v.height * dpr);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
    // CSS size matches the drawing area exactly, so nothing is stretched or blurred.
    canvas.style.width = `${v.width}px`;
    canvas.style.height = `${v.height}px`;
  }
  const ctx = canvas.getContext("2d")!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, v.width, v.height);
  return ctx;
}

/** Crisp 1px lines: draw on half pixels. */
/** A sharp 1-pixel line position, on the device pixel grid (finding 29). */
const half = (n: number) => crisp(n);

/** How a pitch row is shaded: by the project's scale, or all alike when there's no key (FL's default). */
export type RowKind = "plain" | "in" | "out" | "root";
export function rowKind(pitch: number, key: ProjectKey | null): RowKind {
  if (!key) return "plain";
  const steps: readonly number[] = SCALES.find((s) => s.id === key.scale)?.steps ?? [];
  const degree = (((pitch - key.root) % 12) + 12) % 12;
  return degree === 0 ? "root" : steps.includes(degree) ? "in" : "out";
}

export function drawGrid(
  ctx: CanvasRenderingContext2D,
  v: View,
  p: Palette,
  loopTicks: number,
  snap: number,
  key: ProjectKey | null = null,
  timeSelection: readonly [number, number] | null = null,
) {
  const right = v.width;
  const bottom = v.height;
  // Rows: all alike with no key (FL Studio's default shading). With a key, as FL's scale
  // highlighting: notes outside the scale darker, the root lighter.
  const first = Math.min(PITCH_MAX, PITCH_MAX - Math.floor(v.scrollTop / v.rowH) + 1);
  for (let pitch = first; pitch >= 0; pitch--) {
    const y = yOfPitch(v, pitch);
    if (y > bottom) break;
    const kind = rowKind(pitch, key);
    ctx.fillStyle = kind === "out" ? p.n1! : kind === "root" ? p.n3! : p.n2!;
    ctx.fillRect(KEYS_W, y, right - KEYS_W, v.rowH);
    // A faint line between rows; a stronger one between octaves (below each C).
    ctx.fillStyle = pitch % 12 === 0 ? p.n6! : p.n1!;
    const line = Math.min(1, v.rowH / 4);
    ctx.fillRect(KEYS_W, y + v.rowH - line, right - KEYS_W, line);
  }
  // The grid runs to the edge of the view, past the pattern's end (dimmed below), so zooming out
  // shows more bars, as in FL Studio, instead of squeezing the pattern into a corner.
  const visibleEnd = (right - KEYS_W + v.scrollLeft) / v.px;
  // Every second bar is lifted slightly so bars are easy to count.
  ctx.save();
  ctx.globalAlpha = 0.035;
  ctx.fillStyle = p.n12!;
  for (let bar = 1; bar * BAR_TICKS < visibleEnd; bar += 2) {
    const x = xOfTick(v, bar * BAR_TICKS);
    ctx.fillRect(x, RULER_H, BAR_TICKS * v.px, bottom - RULER_H);
  }
  ctx.restore();
  // Vertical lines at the snap size (gridUnit), beats stronger, bars strongest.
  const unit = gridUnit(snap, v.px);
  const startTick = Math.max(0, Math.floor(v.scrollLeft / v.px / unit) * unit);
  const endTick = visibleEnd + unit;
  for (let t = startTick; t <= endTick; t += unit) {
    const x = half(xOfTick(v, t));
    if (x < KEYS_W) continue;
    const bar = t % BAR_TICKS === 0;
    const beat = t % PPQ === 0;
    const step = t % STEP_TICKS === 0;
    ctx.fillStyle = bar ? p.n7! : p.n6!;
    ctx.globalAlpha = bar ? 1 : beat ? 1 : step ? 0.75 : 0.5;
    ctx.fillRect(x - 0.5, RULER_H, 1, bottom - RULER_H);
  }
  ctx.globalAlpha = 1;
  // Past the end of the pattern: darkened, notes there are hidden but kept.
  const endX = xOfTick(v, loopTicks);
  if (endX < right) {
    ctx.save();
    ctx.globalAlpha = 0.7;
    ctx.fillStyle = p.n1!;
    ctx.fillRect(Math.max(KEYS_W, endX), RULER_H, right - Math.max(KEYS_W, endX), bottom - RULER_H);
    ctx.restore();
  }
  drawRuler(ctx, v, p, loopTicks, timeSelection);
  drawKeys(ctx, v, p, key);
}

function drawRuler(ctx: CanvasRenderingContext2D, v: View, p: Palette, loopTicks: number, timeSelection: readonly [number, number] | null) {
  ctx.fillStyle = p.n1!;
  ctx.fillRect(KEYS_W, 0, v.width - KEYS_W, RULER_H);
  if (timeSelection) {
    const start = Math.max(KEYS_W, xOfTick(v, timeSelection[0]));
    const end = Math.min(v.width, xOfTick(v, timeSelection[1]));
    ctx.fillStyle = p.n6!;
    if (end > start) ctx.fillRect(start, 0, end - start, RULER_H);
  }
  ctx.fillStyle = p.n6!;
  ctx.fillRect(KEYS_W, RULER_H - 1, v.width - KEYS_W, 1);
  ctx.font = `500 11px ${p.mono}`;
  ctx.textBaseline = "middle";
  // Label every bar, or every 2nd, 4th… bar when zoomed out far enough that labels would touch.
  let labelEvery = 1;
  while (labelEvery * BAR_TICKS * v.px < 28 && labelEvery < 64) labelEvery *= 2;
  const beatTicks = PPQ * v.px >= MIN_LINE_PX;
  const first = Math.max(0, Math.floor(v.scrollLeft / v.px / PPQ) * PPQ);
  const last = (v.width - KEYS_W + v.scrollLeft) / v.px;
  for (let t = first; t <= last; t += PPQ) {
    const x = xOfTick(v, t);
    if (x < KEYS_W - 1 || x > v.width) continue;
    const bar = t % BAR_TICKS === 0;
    if (!bar && !beatTicks) continue;
    const past = t >= loopTicks; // beyond the pattern's end: dimmer
    ctx.fillStyle = bar && !past ? p.n11! : past ? p.n7! : p.n9!;
    ctx.fillRect(Math.round(x), bar ? 4 : RULER_H - 6, 1, bar ? RULER_H - 4 : 5);
    if (bar && (t / BAR_TICKS) % labelEvery === 0)
      ctx.fillText(String(t / BAR_TICKS + 1), Math.round(x) + 4, RULER_H / 2);
    else if (PPQ * v.px > 36) {
      const barNumber = Math.floor(t / BAR_TICKS) + 1;
      const beat = (t % BAR_TICKS) / PPQ + 1;
      ctx.fillStyle = p.n9!;
      ctx.fillText(`${barNumber}.${beat}`, Math.round(x) + 3, RULER_H / 2);
    }
  }
}

function drawKeys(ctx: CanvasRenderingContext2D, v: View, p: Palette, key: ProjectKey | null) {
  ctx.fillStyle = p.n1!;
  ctx.fillRect(0, 0, KEYS_W, v.height);
  const labelAll = v.rowH >= LABEL_ALL_ROW_H;
  ctx.font = `500 ${Math.min(11, Math.max(9, Math.floor(v.rowH * 0.62)))}px ${p.mono}`;
  ctx.textBaseline = "middle";
  for (let pitch = PITCH_MAX; pitch >= 0; pitch--) {
    const y = yOfPitch(v, pitch);
    if (y + v.rowH < RULER_H) continue;
    if (y > v.height) break;
    const black = isBlackKey(pitch);
    const kind = rowKind(pitch, key);
    ctx.fillStyle = black ? p["key-black"]! : p["key-white"]!;
    ctx.fillRect(0, y, black ? KEYS_W * 0.62 : KEYS_W - 1, v.rowH - Math.min(1, v.rowH / 4));
    // The scale's notes get a mark at the key's edge; the root a longer one.
    if (v.rowH >= 4 && (kind === "in" || kind === "root")) {
      ctx.fillStyle = p.n12!;
      ctx.fillRect(KEYS_W - 4, y + 1, 3, v.rowH - 3);
      if (kind === "root") ctx.fillRect(KEYS_W - 8, y + 1, 3, v.rowH - 3);
    }
    if ((pitch % 12 === 0 && v.rowH >= 1) || labelAll) {
      ctx.fillStyle = black ? p["key-black-text"]! : p["key-white-text"]!;
      ctx.fillText(pitchName(pitch), black ? 4 : KEYS_W - 30, y + v.rowH / 2);
    }
  }
  // Corner above the keys.
  ctx.fillStyle = p.n1!;
  ctx.fillRect(0, 0, KEYS_W, RULER_H);
  ctx.fillStyle = p.n6!;
  ctx.fillRect(KEYS_W - 1, 0, 1, v.height);
}

export interface NotesLayer {
  readonly notes: readonly NoteEntry[];
  readonly ghosts: readonly NoteEntry[];
  readonly selected: ReadonlySet<string>;
  /** Notes hidden while a gesture previews them elsewhere, or marked for deletion. */
  readonly hidden: ReadonlySet<string>;
  readonly preview: readonly Note[];
  readonly marquee: { x0: number; y0: number; x1: number; y1: number } | null;
  /** The Slice tool's cut: a line at `tick` from one pitch row to another. */
  readonly knife?: { tick: number; fromPitch: number; toPitch: number } | null;
  readonly color: string;
  /** Palette key of any channel's colour (ghosts and partners' drags are other channels). */
  readonly colorKey: (ch: number) => string;
  readonly loopTicks: number;
  /** Notes a partner is holding: drawn with a dashed outline in their colour (palette key). */
  readonly held: ReadonlyMap<string, string>;
  /** Partners' in-progress drags: ghost notes outlined in their colour. */
  readonly remote: readonly { readonly color: string; readonly notes: readonly Note[] }[];
  /** Notes each partner has selected: a thin outline in their colour. */
  readonly remoteSelected: ReadonlyMap<string, string>;
  /** The cell under each partner's pointer: an outline in their colour. */
  readonly remoteHover: readonly { readonly color: string; readonly name: string; readonly tick: number; readonly len: number; readonly pitch: number }[];
  /** Partners' pointers: tick, and pitch as a fraction (row p spans p to p + 1). */
  readonly cursors?: readonly { readonly color: string; readonly name: string; readonly tick: number; readonly pitch: number }[];
}

export function drawNotes(ctx: CanvasRenderingContext2D, v: View, p: Palette, layer: NotesLayer) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(KEYS_W, RULER_H, v.width - KEYS_W, v.height - RULER_H);
  ctx.clip();
  const visible = (n: Note) => n.tick < layer.loopTicks;
  const compact = v.rowH < 6;
  type NoteRect = ReturnType<typeof noteRect>;
  const compactFill = (r: NoteRect) => ctx.fillRect(r.x, r.y + r.h * 0.15, r.w, r.h * 0.7);
  const outline = (r: NoteRect, color: string, held = false) => {
    ctx.strokeStyle = color;
    if (held) ctx.setLineDash([3, 2]);
    if (compact) {
      ctx.lineWidth = Math.min(1, r.h * 0.2);
      ctx.strokeRect(r.x, r.y + r.h * 0.25, r.w, r.h / 2);
    } else {
      const inset = held ? 0.75 : 0.5;
      ctx.lineWidth = held ? 1.5 : 1;
      ctx.strokeRect(Math.round(r.x) + inset, Math.round(r.y) + 1 + inset, Math.round(r.w) - 2 * inset, r.h - 1 - 2 * inset);
    }
    if (held) ctx.setLineDash([]);
  };

  for (const { note } of layer.ghosts) {
    if (!visible(note)) continue;
    const r = noteRect(v, note);
    if (r.x > v.width || r.x + r.w < KEYS_W) continue;
    ctx.globalAlpha = 0.22;
    ctx.fillStyle = p[layer.colorKey(note.ch)]!;
    if (compact) compactFill(r);
    else if (note.step) {
      // A step from the Sequencer: a faint tab, as the real ones.
      ctx.beginPath();
      ctx.roundRect(Math.round(r.x) + 0.5, Math.round(r.y) + 1.5, r.w, r.h - 2, Math.min(3, r.w / 2));
      ctx.fill();
    } else ctx.fillRect(r.x, r.y + 2, r.w, r.h - 4);
  }
  ctx.globalAlpha = 1;

  const drawOne = (note: Note, selected: boolean) => {
    const r = noteRect(v, note);
    if (r.x > v.width || r.x + r.w < KEYS_W) return;
    if (compact) {
      ctx.fillStyle = note.mute ? p.n5! : layer.color;
      ctx.globalAlpha = note.mute ? 1 : 0.45 + 0.55 * (note.vel / 127);
      compactFill(r);
      ctx.globalAlpha = 1;
      if (selected || note.mute) outline(r, selected ? p.n12! : layer.color);
      return;
    }
    if (note.step) {
      // A step note (FL): an upright rounded tab centred on its step's line, nearly the row's
      // height, the same size at any zoom.
      const tab = { x: Math.round(r.x) + 0.5, y: Math.round(r.y) + 1.5, w: r.w, h: r.h - 2 };
      const radius = Math.min(3, tab.w / 2);
      ctx.beginPath();
      ctx.roundRect(tab.x, tab.y, tab.w, tab.h, radius);
      ctx.fillStyle = note.mute ? p.n5! : layer.color;
      ctx.globalAlpha = note.mute ? 1 : 0.45 + 0.55 * (note.vel / 127);
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.lineWidth = 1;
      ctx.strokeStyle = selected ? p.n12! : note.mute ? layer.color : p.n1!;
      ctx.stroke();
      return;
    }
    // Brightness follows velocity: 45% at 1, 100% at 127.
    ctx.fillStyle = p.n1!;
    ctx.fillRect(r.x, r.y + 1, r.w, r.h - 1);
    if (note.mute) {
      // Muted: grey fill, channel colour only as an outline, so it reads as "there, but silent".
      ctx.fillStyle = p.n5!;
      ctx.fillRect(r.x + 1, r.y + 2, Math.max(1, r.w - 2), r.h - 3);
      ctx.strokeStyle = layer.color;
      ctx.globalAlpha = 0.6;
      ctx.lineWidth = 1;
      ctx.strokeRect(Math.round(r.x) + 1.5, Math.round(r.y) + 2.5, Math.max(1, Math.round(r.w) - 3), r.h - 4);
    } else {
      ctx.globalAlpha = 0.45 + 0.55 * (note.vel / 127);
      ctx.fillStyle = layer.color;
      ctx.fillRect(r.x + 1, r.y + 2, Math.max(1, r.w - 2), r.h - 3);
    }
    ctx.globalAlpha = 1;
    // A slide note (FL): a dark ramp rising across its start. A porta note: a short dark diagonal.
    if ((note.slide || note.porta) && r.w > 4) {
      const top = r.y + 2;
      const h = r.h - 3;
      const w = Math.min(12, r.w - 2);
      ctx.fillStyle = p.n1!;
      ctx.strokeStyle = p.n1!;
      if (note.slide) {
        ctx.globalAlpha = 0.55;
        ctx.beginPath();
        ctx.moveTo(r.x + 1, top + h);
        ctx.lineTo(r.x + 1 + w, top);
        ctx.lineTo(r.x + 1 + w, top + h);
        ctx.closePath();
        ctx.fill();
        ctx.globalAlpha = 1;
      } else {
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(r.x + 2, top + h - 1);
        ctx.lineTo(r.x + 2 + Math.min(6, w), top + 1);
        ctx.stroke();
      }
    }
    if (selected) {
      ctx.strokeStyle = p.n12!;
      ctx.lineWidth = 1;
      ctx.strokeRect(Math.round(r.x) + 0.5, Math.round(r.y) + 1.5, Math.round(r.w) - 1, r.h - 2);
    }
    if (r.w > 30 && r.h >= LABEL_ALL_ROW_H) {
      ctx.fillStyle = p.n1!;
      ctx.font = `600 9px ${p.mono}`;
      ctx.textBaseline = "middle";
      ctx.fillText(pitchName(note.pitch), r.x + 4, r.y + v.rowH / 2 + 0.5);
    }
  };

  for (const { id, note } of layer.notes) {
    if (layer.hidden.has(id) || !visible(note)) continue;
    drawOne(note, layer.selected.has(id));
    const selectedBy = layer.remoteSelected?.get(id);
    if (selectedBy && !layer.held.has(id)) {
      const r = noteRect(v, note);
      outline(r, p[selectedBy]!);
    }
    const holder = layer.held.get(id);
    if (holder) {
      const r = noteRect(v, note);
      outline(r, p[holder]!, true);
    }
  }
  for (const note of layer.preview) drawOne(note, true);
  // Fill means channel, outline means person (docs/09-ui-design.md section 4).
  for (const drag of layer.remote) {
    for (const note of drag.notes) {
      if (!visible(note)) continue;
      const r = noteRect(v, note);
      ctx.globalAlpha = 0.35;
      ctx.fillStyle = p[layer.colorKey(note.ch)]!;
      if (compact) compactFill(r);
      else ctx.fillRect(r.x + 1, r.y + 2, Math.max(1, r.w - 2), r.h - 3);
      ctx.globalAlpha = 1;
      outline(r, p[drag.color]!);
    }
  }

  for (const h of layer.remoteHover ?? []) {
    if (h.tick >= layer.loopTicks) continue;
    const r = noteRect(v, { ch: 0, tick: h.tick, len: h.len, pitch: h.pitch, vel: 0 });
    // The name is on their cursor (drawn last).
    if (compact) outline(r, p[h.color]!);
    else {
      ctx.strokeStyle = p[h.color]!;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(Math.round(r.x) + 0.75, Math.round(r.y) + 0.75, Math.max(4, Math.round(r.w) - 1.5), r.h - 0.5);
    }
  }

  if (layer.knife) {
    const { tick, fromPitch, toPitch } = layer.knife;
    const x = half(xOfTick(v, tick));
    const top = yOfPitch(v, Math.max(fromPitch, toPitch));
    const bottom = yOfPitch(v, Math.min(fromPitch, toPitch)) + v.rowH;
    ctx.fillStyle = p.n12!;
    ctx.fillRect(x - 0.5, top, 1, bottom - top);
    ctx.fillRect(x - 3, top, 6, 1);
    ctx.fillRect(x - 3, bottom - 1, 6, 1);
  }

  if (layer.marquee) {
    const { x0, y0, x1, y1 } = layer.marquee;
    ctx.globalAlpha = 0.06;
    ctx.fillStyle = p.n12!;
    ctx.fillRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
    ctx.globalAlpha = 1;
    ctx.strokeStyle = p.n12!;
    ctx.setLineDash([3, 3]);
    ctx.strokeRect(
      half(Math.min(x0, x1)),
      half(Math.min(y0, y1)),
      Math.round(Math.abs(x1 - x0)),
      Math.round(Math.abs(y1 - y0)),
    );
    ctx.setLineDash([]);
  }
  ctx.restore();
  // Partners' pointers last, over everything, unclipped so a name near an edge stays readable.
  for (const c of layer.cursors ?? [])
    drawPartnerCursor(ctx, xOfTick(v, c.tick), RULER_H + (PITCH_MAX + 1 - c.pitch) * v.rowH - v.scrollTop, p[c.color]!, p.n1!, p["overlay-shadow"]!, p.cond!, c.name);
}
