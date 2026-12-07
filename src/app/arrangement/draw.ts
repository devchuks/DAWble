/**
 * Canvas drawing for the Arrangement: track rows and headers, bar lines, the ruler, and clips with
 * a preview of their pattern's notes (one row per pitch within each channel, in the channel's
 * colour). Colours come from tokens.css through the Piano Roll's palette.
 */
import { BAR_TICKS, PPQ, STEP_TICKS, TRACK_COUNT, clipSpeedAtTempo, defaultTrackName, isAudioClip, type AudioClip, type ChannelInfo, type Clip, isAutoClip, type AutoClip } from "../../../shared/schema";
import { PEAK_FRAMES } from "../../samples/peaks";
import { gridUnit } from "../pianoroll/geometry";
import type { PatternSnapshot } from "../../../shared/doc";
import type { Palette } from "../pianoroll/draw";
import { drawPartnerCursor } from "../../ui/PartnerCursor";
import { valueAt } from "../../../shared/automation";
import { trackOfY, HEADER_W, RULER_H, xOfTick, yOfTrack, type View } from "./geometry";
import { crisp } from "../../ui/display";

/** A sharp 1-pixel line position, on the device pixel grid (finding 29). */
const half = (n: number) => crisp(n);

export interface ArrangementLayer {
  /** The time selection on the ruler (the loop), if any. */
  readonly timeSelection?: readonly [number, number] | null;
  /** Clips to draw, with any gesture already applied. */
  readonly clips: readonly { readonly id: string; readonly clip: Clip }[];
  readonly patterns: ReadonlyMap<string, PatternSnapshot>;
  readonly selected: ReadonlySet<string>;
  /** Being placed or previewed: drawn on top, slightly see-through. */
  readonly drafts: readonly Clip[];
  /** Marked for deletion by a right-drag. */
  readonly erasing: ReadonlySet<string>;
  readonly mutedTracks: ReadonlySet<number>;
  /** Where the song ends (it repeats from the start after this). */
  readonly songTicks: number;
  readonly marquee: { x0: number; y0: number; x1: number; y1: number } | null;
  /** The Slice tool's line while dragging: where it cuts, over which tracks (pixels). */
  readonly slice?: { tick: number; y0: number; y1: number } | null;
  /** Clips a partner is pressing on: dashed outline in their colour (palette key). */
  readonly held: ReadonlyMap<string, string>;
  /** Partners' in-progress drags: drawn see-through, outlined in their colour. */
  readonly remote: readonly { readonly color: string; readonly clips: readonly Clip[] }[];
  /** Partners' pointers: tick, and track as a fraction (0 = top of track 1). */
  readonly cursors?: readonly { readonly color: string; readonly name: string; readonly tick: number; readonly track: number }[];
  readonly trackNames: readonly (string | null)[];
  /** Channels on screen by id: their colour, and their order for the preview's rows. */
  readonly channels: ReadonlyMap<number, ChannelInfo>;
  /** What audio clips show: the sample's name, and its peaks once loaded (else a status). */
  readonly sample: (id: string) => { name: string; peaks?: Float32Array; energy?: Float32Array; rate: number; status: string | null };
  /** Milliseconds per tick at the current tempo (audio plays at its own speed). */
  readonly msPerTick: number;
  /** The snap (ticks): grid lines follow it. */
  readonly snap: number;
  /** What an automation clip moves, in words ("Insert 2 volume"). */
  readonly autoLabel: (target: string) => string;
}

/** Automation points are drawn this big, and grabbed within this distance. */
export const AUTO_POINT_PX = 7;
/** How near a click must be to grab an automation point (larger than the drawn square). */
export const AUTO_POINT_HIT_PX = 12;
/** The curve's area inside an automation clip (below the name strip), for drawing and editing. */
export const autoArea = (y: number, h: number) => ({ top: y + TITLE_H + 3, bottom: y + h - 3 });

/** Height of a clip's name strip; dragging an audio clip's strip up or down changes its gain. */
export const TITLE_H = 15;

/** "-3.5 dB", "+2.0 dB"; nothing at 0. */
export const gainLabel = (db: number) => (db === 0 ? "" : `${db > 0 ? "+" : ""}${db.toFixed(1)} dB`);

interface PreviewRows {
  channels: ReadonlyMap<number, ChannelInfo>;
  byChannel: Map<number, Map<number, number>>;
  count: number;
}

/** Pack the pitches high to low within each channel so even widely spaced chords fit the clip. */
const previewRows = new WeakMap<PatternSnapshot, PreviewRows>();
function rowsOf(pattern: PatternSnapshot, channels: ReadonlyMap<number, ChannelInfo>): PreviewRows {
  const cached = previewRows.get(pattern);
  if (cached?.channels === channels) return cached;
  const pitches = new Map<number, Set<number>>();
  const length = pattern.lengthSteps * STEP_TICKS;
  for (const { note } of pattern.notes) {
    if (note.tick >= length || note.mute || !channels.has(note.ch)) continue;
    let used = pitches.get(note.ch);
    if (!used) pitches.set(note.ch, (used = new Set()));
    used.add(note.pitch);
  }
  const order = [...channels.values()].sort((a, b) => a.order - b.order || a.ch - b.ch);
  const rows: PreviewRows = { channels, byChannel: new Map(), count: 0 };
  for (const { ch } of order) {
    const used = pitches.get(ch);
    if (used) rows.byChannel.set(ch, new Map([...used].sort((a, b) => b - a).map((pitch) => [pitch, rows.count++])));
  }
  previewRows.set(pattern, rows);
  return rows;
}

export function drawArrangement(ctx: CanvasRenderingContext2D, v: View, p: Palette, layer: ArrangementLayer) {
  const right = v.width;
  const bottom = v.height;
  ctx.fillStyle = p.n2!;
  ctx.fillRect(0, 0, right, bottom);

  // Track rows, alternating slightly; muted tracks darker.
  for (let t = 0; t < TRACK_COUNT; t++) {
    const y = yOfTrack(v, t);
    if (y + v.trackH < RULER_H || y > bottom) continue;
    ctx.fillStyle = layer.mutedTracks.has(t) ? p.n1! : t % 2 ? p.n2! : p.n3!;
    ctx.fillRect(HEADER_W, y, right - HEADER_W, v.trackH);
    ctx.fillStyle = p.n1!;
    ctx.fillRect(HEADER_W, Math.round(y + v.trackH) - 1, right - HEADER_W, 1);
  }

  // Grid lines at the snap's spacing (as fine as the zoom allows), beats stronger, bars strongest.
  const unit = gridUnit(layer.snap, v.px);
  const first = Math.max(0, Math.floor(v.scrollLeft / v.px / unit) * unit);
  const last = (right - HEADER_W + v.scrollLeft) / v.px;
  for (let t = first; t <= last; t += unit) {
    const tick = Math.round(t);
    const bar = tick % BAR_TICKS === 0;
    const beat = tick % PPQ === 0;
    const x = half(xOfTick(v, tick));
    if (x < HEADER_W) continue;
    ctx.fillStyle = bar ? p.n7! : p.n6!;
    ctx.globalAlpha = bar ? 1 : beat ? 0.6 : 0.3;
    ctx.fillRect(x - 0.5, RULER_H, 1, bottom - RULER_H);
  }
  ctx.globalAlpha = 1;

  ctx.save();
  ctx.beginPath();
  ctx.rect(HEADER_W, RULER_H, right - HEADER_W, bottom - RULER_H);
  ctx.clip();
  for (const { id, clip } of layer.clips) {
    if (layer.erasing.has(id)) continue;
    const holder = layer.held.get(id);
    drawClip(ctx, v, p, clip, layer, layer.selected.has(id), 1, holder ? { color: p[holder]!, dashed: true } : undefined);
  }
  for (const clip of layer.drafts) drawClip(ctx, v, p, clip, layer, true, 0.75);
  // Fill means pattern, outline means person (docs/09-ui-design.md section 4).
  for (const drag of layer.remote)
    for (const clip of drag.clips) drawClip(ctx, v, p, clip, layer, false, 0.5, { color: p[drag.color]!, dashed: false });
  if (layer.marquee) {
    const { x0, y0, x1, y1 } = layer.marquee;
    ctx.globalAlpha = 0.06;
    ctx.fillStyle = p.n12!;
    ctx.fillRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
    ctx.globalAlpha = 1;
    ctx.strokeStyle = p.n12!;
    ctx.setLineDash([3, 3]);
    ctx.strokeRect(half(Math.min(x0, x1)), half(Math.min(y0, y1)), Math.round(Math.abs(x1 - x0)), Math.round(Math.abs(y1 - y0)));
    ctx.setLineDash([]);
  }
  if (layer.slice) {
    const x = half(xOfTick(v, layer.slice.tick));
    const top = Math.min(layer.slice.y0, layer.slice.y1);
    const tracks = [trackOfY(v, top), trackOfY(v, Math.max(layer.slice.y0, layer.slice.y1))];
    ctx.strokeStyle = p.n12!;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, yOfTrack(v, tracks[0]!));
    ctx.lineTo(x, yOfTrack(v, tracks[1]! + 1));
    ctx.stroke();
  }
  ctx.restore();

  drawRuler(ctx, v, p, layer.songTicks, layer.timeSelection ?? null);
  // The loop: a light band over the tracks between its edges.
  if (layer.timeSelection) {
    const x0 = Math.max(HEADER_W, xOfTick(v, layer.timeSelection[0]));
    const x1 = Math.min(v.width, xOfTick(v, layer.timeSelection[1]));
    if (x1 > x0) {
      ctx.globalAlpha = 0.07;
      ctx.fillStyle = p.n12!;
      ctx.fillRect(x0, RULER_H, x1 - x0, bottom - RULER_H);
      ctx.globalAlpha = 1;
    }
  }
  drawHeaders(ctx, v, p, layer.mutedTracks, layer.trackNames);
  for (const c of layer.cursors ?? []) {
    const x = xOfTick(v, c.tick);
    const y = RULER_H + c.track * v.trackH - v.scrollTop;
    if (x >= HEADER_W - 2 && y >= RULER_H - 2) drawPartnerCursor(ctx, x, y, p[c.color]!, p.n1!, p["overlay-shadow"]!, p.cond!, c.name);
  }
}

function drawClip(
  ctx: CanvasRenderingContext2D,
  v: View,
  p: Palette,
  clip: Clip,
  layer: ArrangementLayer,
  selected: boolean,
  alpha: number,
  /** A partner's outline: their colour, dashed while they hold the clip. */
  person?: { color: string; dashed: boolean },
) {
  const x = xOfTick(v, clip.tick);
  const w = Math.max(3, clip.len * v.px);
  const y = yOfTrack(v, clip.track) + 1;
  const h = v.trackH - 3;
  if (x > v.width || x + w < HEADER_W || y > v.height || y + h < RULER_H) return;
  if (isAudioClip(clip)) {
    drawAudioClip(ctx, v, p, clip, layer, selected, alpha, x, w, y, h, person);
    return;
  }
  if (isAutoClip(clip)) {
    drawAutoClip(ctx, v, p, clip, layer, selected, alpha, x, w, y, h, person);
    return;
  }
  const pattern = layer.patterns.get(clip.pattern);
  const binned = !pattern || pattern.deleted !== null;
  const muted = layer.mutedTracks.has(clip.track) || clip.mute === true;
  ctx.globalAlpha = alpha * (muted ? 0.45 : 1);
  ctx.fillStyle = p.n5!;
  ctx.fillRect(x, y, w, h);
  // Name strip.
  ctx.fillStyle = p.n6!;
  ctx.fillRect(x, y, w, TITLE_H);
  // The pattern's colour, when it has one: a tint over the clip, stronger on the name strip.
  if (pattern && pattern.color !== null) {
    const base = ctx.globalAlpha;
    ctx.fillStyle = p[`ch-${pattern.color}`]!;
    ctx.globalAlpha = base * 0.22;
    ctx.fillRect(x, y + TITLE_H, w, h - TITLE_H);
    ctx.globalAlpha = base * 0.55;
    ctx.fillRect(x, y, w, TITLE_H);
    ctx.globalAlpha = base;
  }
  // Only the part of a long clip that is on screen is drawn (cross-check finding 27).
  const visFrom = Math.max(0, HEADER_W - x);
  const visTo = Math.min(w, v.width - x);
  if (binned) {
    // Hatched: the pattern is in the bin, so this clip is silent until it's restored.
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y + TITLE_H, w, h - TITLE_H);
    ctx.clip();
    ctx.strokeStyle = p.n7!;
    ctx.lineWidth = 1;
    for (let i = Math.floor((visFrom - h) / 6) * 6; i < visTo; i += 6) {
      ctx.beginPath();
      ctx.moveTo(x + i, y + h);
      ctx.lineTo(x + i + h, y);
      ctx.stroke();
    }
    ctx.restore();
  } else {
    const patLen = pattern.lengthSteps * STEP_TICKS;
    const rows = rowsOf(pattern, layer.channels);
    const rowH = (h - TITLE_H - 2) / Math.max(3, rows.count);
    const noteH = Math.min(6, rowH * 0.75);
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y + TITLE_H, w, h - TITLE_H);
    ctx.clip();
    // From the first repeat on screen, not the clip's first (a 300-bar clip scrolled to its end
    // used to walk every repeat before it).
    // A cut or trimmed clip starts part-way into its pattern.
    const start = clip.start ?? 0;
    const firstRep = clip.once ? 0 : Math.max(Math.floor(start / patLen), Math.floor((visFrom / v.px + start) / patLen));
    for (let rep = firstRep; rep * patLen - start < clip.len && (rep === 0 || !clip.once); rep++) {
      const base = clip.tick - start + rep * patLen;
      if (xOfTick(v, base) > v.width) break;
      if (base > clip.tick) {
        ctx.fillStyle = p.n7!;
        ctx.fillRect(Math.round(xOfTick(v, base)), y + TITLE_H, 1, h - TITLE_H);
      }
      for (const { note } of pattern.notes) {
        const row = rows.byChannel.get(note.ch)?.get(note.pitch);
        if (note.tick >= patLen || note.mute || row === undefined) continue;
        const t = base + note.tick;
        if (t < clip.tick) continue;
        if (t >= clip.tick + clip.len) break;
        const nx = xOfTick(v, t);
        if (nx > v.width) break;
        const nw = Math.max(1.5, Math.min(note.len, patLen - note.tick, clip.tick + clip.len - t) * v.px - 0.5);
        ctx.fillStyle = p[`ch-${layer.channels.get(note.ch)!.color}`]!;
        ctx.fillRect(nx, y + TITLE_H + 1 + (row + 0.5) * rowH - noteH / 2, nw, noteH);
      }
    }
    ctx.restore();
  }
  ctx.globalAlpha = alpha * (muted ? 0.6 : 1);
  if (w > 24) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w - 2, TITLE_H);
    ctx.clip();
    ctx.fillStyle = p.n12!;
    ctx.font = `600 11px ${p.cond}`;
    ctx.textBaseline = "middle";
    ctx.fillText(binned ? `${pattern?.name ?? "Pattern"} · in bin` : pattern.name, x + 4, y + TITLE_H / 2);
    ctx.restore();
  }
  ctx.strokeStyle = selected ? p.n12! : p.n7!;
  ctx.lineWidth = 1;
  ctx.strokeRect(Math.round(x) + 0.5, Math.round(y) + 0.5, Math.max(2, Math.round(w) - 1), h - 1);
  if (person) {
    ctx.globalAlpha = 1;
    ctx.strokeStyle = person.color;
    ctx.lineWidth = 1.5;
    if (person.dashed) ctx.setLineDash([3, 2]);
    ctx.strokeRect(Math.round(x) + 0.75, Math.round(y) + 0.75, Math.max(2, Math.round(w) - 1.5), h - 1.5);
    ctx.setLineDash([]);
  }
  ctx.globalAlpha = 1;
}

function drawRuler(ctx: CanvasRenderingContext2D, v: View, p: Palette, songTicks: number, timeSelection: readonly [number, number] | null) {
  ctx.fillStyle = p.n1!;
  ctx.fillRect(HEADER_W, 0, v.width - HEADER_W, RULER_H);
  if (timeSelection) {
    const start = Math.max(HEADER_W, xOfTick(v, timeSelection[0]));
    const end = Math.min(v.width, xOfTick(v, timeSelection[1]));
    ctx.fillStyle = p.n6!;
    if (end > start) ctx.fillRect(start, 0, end - start, RULER_H);
  }
  ctx.fillStyle = p.n6!;
  ctx.fillRect(HEADER_W, RULER_H - 1, v.width - HEADER_W, 1);
  ctx.font = `500 11px ${p.mono}`;
  ctx.textBaseline = "middle";
  let labelEvery = 1;
  while (labelEvery * BAR_TICKS * v.px < 28 && labelEvery < 64) labelEvery *= 2;
  const first = Math.max(0, Math.floor(v.scrollLeft / v.px / BAR_TICKS) * BAR_TICKS);
  const last = (v.width - HEADER_W + v.scrollLeft) / v.px;
  for (let t = first; t <= last; t += BAR_TICKS) {
    const x = xOfTick(v, t);
    if (x < HEADER_W - 1) continue;
    const past = t >= songTicks;
    ctx.fillStyle = past ? p.n7! : p.n11!;
    ctx.fillRect(Math.round(x), 4, 1, RULER_H - 4);
    if ((t / BAR_TICKS) % labelEvery === 0) ctx.fillText(String(t / BAR_TICKS + 1), Math.round(x) + 4, RULER_H / 2);
  }
  // Song end marker.
  const endX = xOfTick(v, songTicks);
  if (endX >= HEADER_W && endX <= v.width) {
    ctx.fillStyle = p.n12!;
    ctx.beginPath();
    ctx.moveTo(endX, RULER_H - 1);
    ctx.lineTo(endX - 5, RULER_H - 7);
    ctx.lineTo(endX - 5, RULER_H - 1);
    ctx.fill();
  }
}

function drawHeaders(
  ctx: CanvasRenderingContext2D,
  v: View,
  p: Palette,
  muted: ReadonlySet<number>,
  names: readonly (string | null)[],
) {
  ctx.fillStyle = p.n1!;
  ctx.fillRect(0, 0, HEADER_W, v.height);
  ctx.font = `600 11px ${p.cond}`;
  ctx.textBaseline = "middle";
  for (let t = 0; t < TRACK_COUNT; t++) {
    const y = yOfTrack(v, t);
    if (y + v.trackH < RULER_H || y > v.height) continue;
    ctx.fillStyle = p.n3!;
    ctx.fillRect(0, y, HEADER_W - 1, v.trackH - 1);
    // Mute light: lit when the track plays.
    const on = !muted.has(t);
    ctx.fillStyle = on ? p.n11! : p.n6!;
    ctx.beginPath();
    ctx.arc(14, y + v.trackH / 2, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = on ? p.n11! : p.n9!;
    ctx.save();
    ctx.beginPath();
    ctx.rect(26, y, HEADER_W - 30, v.trackH);
    ctx.clip();
    ctx.fillText(names[t] ?? defaultTrackName(t), 26, y + v.trackH / 2);
    ctx.restore();
  }
  ctx.fillStyle = p.n1!;
  ctx.fillRect(0, 0, HEADER_W, RULER_H);
  ctx.fillStyle = p.n6!;
  ctx.fillRect(HEADER_W - 1, 0, 1, v.height);
}

/**
 * An audio clip: the waveform of the part of the file it plays, its name and gain in the title
 * strip, fade-in and fade-out slopes from the top corners, "Missing sample" while the file isn't
 * here. Muted clips and clips on muted tracks are dimmed.
 */
function drawAudioClip(
  ctx: CanvasRenderingContext2D,
  v: View,
  p: Palette,
  clip: AudioClip,
  layer: ArrangementLayer,
  selected: boolean,
  alpha: number,
  x: number,
  w: number,
  y: number,
  h: number,
  person?: { color: string; dashed: boolean },
) {
  const info = layer.sample(clip.sample);
  const channel = clip.channel === undefined ? undefined : layer.channels.get(clip.channel);
  const muted = layer.mutedTracks.has(clip.track) || clip.mute === true || (clip.channel !== undefined && !channel);
  ctx.globalAlpha = alpha * (muted ? 0.45 : 1);
  ctx.fillStyle = p.n4!;
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = p.n6!;
  ctx.fillRect(x, y, w, TITLE_H);
  const body = { top: y + TITLE_H + 1, h: h - TITLE_H - 2 };
  const mid = body.top + body.h / 2;
  const rate = clipSpeedAtTempo(clip, 60000 / (layer.msPerTick * PPQ));
  if (info.peaks) {
    // One column per pixel with a dim peak and a brighter RMS core.
    const framesPerPx = (v.px > 0 ? layer.msPerTick / v.px : 0) * (info.rate / 1000) * rate;
    const startFrame = (clip.offset / 1000) * info.rate;
    const gain = 10 ** (clip.gain / 20);
    const halfHeight = Math.max(0, (body.h - 6) / 2);
    const x0 = Math.max(x, HEADER_W);
    const x1 = Math.min(x + w, v.width);
    for (let px = Math.floor(x0); px < x1; px++) {
      const f0 = startFrame + Math.max(0, px - x) * framesPerPx;
      const i0 = Math.floor(f0 / PEAK_FRAMES);
      const i1 = Math.max(i0 + 1, Math.ceil((f0 + framesPerPx) / PEAK_FRAMES));
      if (i0 >= info.peaks.length) break;
      let peak = 0;
      let energy = 0;
      const last = Math.min(i1, info.peaks.length);
      for (let i = i0; i < last; i++) {
        peak = Math.max(peak, info.peaks[i]!);
        energy += info.energy?.[i] ?? 0;
      }
      const a = Math.min(1, peak * gain) * halfHeight;
      const rms = Math.sqrt(energy / (last - i0));
      const core = Math.min(Math.max(0, a - 1), rms * gain * halfHeight);
      ctx.fillStyle = p.n8!;
      ctx.fillRect(px, mid - a, 1, Math.max(1, a * 2));
      ctx.fillStyle = p.n11!;
      ctx.fillRect(px, mid - core, 1, Math.max(1, core * 2));
    }
  } else {
    ctx.fillStyle = p.n7!;
    ctx.fillRect(x, mid, w, 1);
  }
  // Fades: a slope from the clip's edge, over the faded part.
  const fadeIn = (clip.fadeIn / layer.msPerTick) * v.px;
  const fadeOut = (clip.fadeOut / layer.msPerTick) * v.px;
  ctx.strokeStyle = p.n12!;
  ctx.lineWidth = 1;
  if (fadeIn > 0) {
    ctx.beginPath();
    ctx.moveTo(x, y + h);
    ctx.lineTo(x + Math.min(fadeIn, w), body.top);
    ctx.stroke();
  }
  if (fadeOut > 0) {
    ctx.beginPath();
    ctx.moveTo(x + w, y + h);
    ctx.lineTo(x + w - Math.min(fadeOut, w), body.top);
    ctx.stroke();
  }
  ctx.globalAlpha = alpha * (muted ? 0.6 : 1);
  if (w > 24) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w - 2, TITLE_H);
    ctx.clip();
    ctx.fillStyle = p.n12!;
    ctx.font = `600 11px ${p.cond}`;
    ctx.textBaseline = "middle";
    const speed = rate !== 1 ? `${Math.round(rate * 100)} % speed` : "";
    const extra = [gainLabel(clip.gain), speed, info.status ?? "", clip.mute ? "muted" : ""].filter(Boolean).join(" · ");
    const name = channel?.name ?? info.name;
    ctx.fillText(extra ? `${name} · ${extra}` : name, x + 4, y + TITLE_H / 2);
    ctx.restore();
  }
  ctx.strokeStyle = selected ? p.n12! : p.n7!;
  ctx.lineWidth = 1;
  ctx.strokeRect(Math.round(x) + 0.5, Math.round(y) + 0.5, Math.max(2, Math.round(w) - 1), h - 1);
  if (person) {
    ctx.globalAlpha = 1;
    ctx.strokeStyle = person.color;
    ctx.lineWidth = 1.5;
    if (person.dashed) ctx.setLineDash([3, 2]);
    ctx.strokeRect(Math.round(x) + 0.75, Math.round(y) + 0.75, Math.max(2, Math.round(w) - 1.5), h - 1.5);
    ctx.setLineDash([]);
  }
  ctx.globalAlpha = 1;
}

/** An automation clip: what it moves, and its curve with its points. */
function drawAutoClip(
  ctx: CanvasRenderingContext2D,
  v: View,
  p: Palette,
  clip: AutoClip,
  layer: ArrangementLayer,
  selected: boolean,
  alpha: number,
  x: number,
  w: number,
  y: number,
  h: number,
  person?: { color: string; dashed: boolean },
) {
  const muted = layer.mutedTracks.has(clip.track) || clip.mute === true;
  ctx.globalAlpha = alpha * (muted ? 0.45 : 1);
  ctx.fillStyle = p.n3!;
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = p.n6!;
  ctx.fillRect(x, y, w, TITLE_H);
  const area = autoArea(y, h);
  const px = (t: number) => x + t * v.px;
  const py = (val: number) => area.bottom - val * (area.bottom - area.top);
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y + TITLE_H, w, h - TITLE_H);
  ctx.clip();
  ctx.strokeStyle = p.n12!;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  // Points past the clip's end are kept (a shortened clip) but not drawn: the line ends at the
  // curve's value at the clip's end.
  const pts = clip.points.filter((pt) => pt.t <= clip.len);
  ctx.moveTo(x, py(valueAt(clip.points, 0)));
  for (const pt of pts) ctx.lineTo(px(pt.t), py(pt.v));
  ctx.lineTo(x + w, py(valueAt(clip.points, clip.len)));
  ctx.stroke();
  ctx.fillStyle = p.n12!;
  const r = AUTO_POINT_PX / 2;
  for (const pt of pts) ctx.fillRect(Math.round(px(pt.t) - r), Math.round(py(pt.v) - r), AUTO_POINT_PX, AUTO_POINT_PX);
  ctx.restore();
  ctx.globalAlpha = alpha * (muted ? 0.6 : 1);
  if (w > 24) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w - 2, TITLE_H);
    ctx.clip();
    ctx.fillStyle = p.n12!;
    ctx.font = `600 11px ${p.cond}`;
    ctx.textBaseline = "middle";
    ctx.fillText(`${layer.autoLabel(clip.auto)}${clip.mute ? " · muted" : ""}`, x + 4, y + TITLE_H / 2);
    ctx.restore();
  }
  ctx.strokeStyle = selected ? p.n12! : p.n7!;
  ctx.lineWidth = 1;
  ctx.strokeRect(Math.round(x) + 0.5, Math.round(y) + 0.5, Math.max(2, Math.round(w) - 1), h - 1);
  if (person) {
    ctx.globalAlpha = 1;
    ctx.strokeStyle = person.color;
    ctx.lineWidth = 1.5;
    if (person.dashed) ctx.setLineDash([3, 2]);
    ctx.strokeRect(Math.round(x) + 0.75, Math.round(y) + 0.75, Math.max(2, Math.round(w) - 1.5), h - 1.5);
    ctx.setLineDash([]);
  }
  ctx.globalAlpha = 1;
}
