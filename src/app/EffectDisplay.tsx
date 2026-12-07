/**
 * The picture on each effect card in the Mixer, which you can also edit by dragging (FL's
 * Parametric EQ 2 grammar; geometry and gestures in effectGeometry.ts):
 * - EQ: its frequency curve with a point per band; drag a point, wheel on the middle one for width.
 * - Compressor: input against output; drag the threshold line, the curve for ratio or makeup.
 *   While audio plays, a point rides the curve at the input level and a bar shows the gain reduction.
 * - Delay: the dry sound and each echo; drag the first echo for time and mix, a later one for feedback.
 * - Reverb: its impulse (Ableton Hybrid Reverb's kind of picture); drag the start, the end, the tail.
 * - Saturation: input against output; drag up or down for drive.
 * Every drag is shown as it moves and saved once, when you let go (one edit, one undo step).
 */
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import {
  clipOut,
  compOutDb,
  delayTaps,
  eqDb,
  logFrequencies,
  reverbLevel,
  satOut,
} from "../audio/effects/curves";
import { hint } from "../ui/hint";
import { formatParam, paramSpec } from "../../shared/devices";
import {
  clipView,
  compView,
  delayView,
  eqHandles,
  eqView,
  gesturesFor,
  reverbSpan,
  reverbView,
  type Move,
  type Params,
  type Patch,
} from "./effectGeometry";

/** Each effect's colour (channel palette), on its card's header and picture. */
export const EFFECT_COLORS: Readonly<Record<string, number>> = {
  eq: 5,
  comp: 0,
  reverb: 3,
  delay: 4,
  sat: 1,
  clip: 10,
};
export const effectColor = (device: string) => `var(--ch-${EFFECT_COLORS[device] ?? 11})`;

interface Draw {
  ctx: CanvasRenderingContext2D;
  w: number;
  h: number;
  /** Colours from the theme. */
  c: { fx: string; line: string; text: string; strong: string; hot: string };
}

const RATE = 48000;

function grid({ ctx, w, h, c }: Draw, xs: readonly number[], ys: readonly number[]) {
  ctx.fillStyle = c.line;
  for (const x of xs) ctx.fillRect(Math.round(x), 0, 1, h);
  for (const y of ys) ctx.fillRect(0, Math.round(y), w, 1);
}

function label(
  { ctx, c }: Draw,
  text: string,
  x: number,
  y: number,
  align: CanvasTextAlign = "left",
) {
  ctx.fillStyle = c.text;
  ctx.textAlign = align;
  ctx.fillText(text, x, y);
}

/** A line through `points` (px), filled to `base` (px) in the effect's colour. */
function curve(d: Draw, points: readonly [number, number][], base: number) {
  const { ctx, c } = d;
  ctx.beginPath();
  points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.strokeStyle = c.fx;
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.lineTo(points.at(-1)![0], base);
  ctx.lineTo(points[0]![0], base);
  ctx.closePath();
  ctx.globalAlpha = 0.22;
  ctx.fillStyle = c.fx;
  ctx.fill();
  ctx.globalAlpha = 1;
}

/** A point you can grab: filled, or hollow for one that only moves sideways. */
function dot({ ctx, c }: Draw, x: number, y: number, filled: boolean) {
  ctx.beginPath();
  ctx.arc(x, y, 4, 0, Math.PI * 2);
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = c.fx;
  ctx.fillStyle = filled ? c.fx : c.line;
  ctx.fill();
  ctx.stroke();
}

function dashedDiagonal({ ctx, c }: Draw, x0: number, y0: number, x1: number, y1: number) {
  ctx.setLineDash([3, 3]);
  ctx.strokeStyle = c.text;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.stroke();
  ctx.setLineDash([]);
}

type Meter = { inDb: number; reductionDb: number } | null;
type Spectrum = { db: Float32Array; rate: number } | null;

function drawDevice(device: string, d: Draw, p: Params, bpm: number, span: number, meter: Meter, spectrum: Spectrum = null) {
  const { w, h } = d;
  if (device === "eq") {
    const v = eqView(w, h);
    grid(d, [100, 1000, 10000].map(v.x), [12, 6, -6, -12].map(v.y));
    // What comes out, faintly behind the curve (FL's Parametric EQ 2 and openDAW show it too):
    // -90 dB at the bottom, 0 dB at the top.
    if (spectrum) {
      const bins = spectrum.db.length;
      d.ctx.beginPath();
      d.ctx.moveTo(0, h);
      for (let x = 0; x <= w; x += 2) {
        const hz = 20 * 1000 ** (x / w);
        const bin = Math.min(bins - 1, Math.round((hz / (spectrum.rate / 2)) * bins));
        const db = Math.max(-90, Math.min(0, spectrum.db[bin]!));
        d.ctx.lineTo(x, h - ((db + 90) / 90) * h);
      }
      d.ctx.lineTo(w, h);
      d.ctx.closePath();
      d.ctx.globalAlpha = 0.18;
      d.ctx.fillStyle = d.c.text;
      d.ctx.fill();
      d.ctx.globalAlpha = 1;
    }
    d.ctx.fillStyle = d.c.text;
    d.ctx.fillRect(0, Math.round(v.y(0)), w, 1);
    curve(
      d,
      logFrequencies(Math.max(40, Math.round(w / 2))).map((hz) => [
        v.x(hz),
        v.y(eqDb(p, hz, RATE)),
      ]),
      v.y(0),
    );
    for (const hd of eqHandles(p, RATE)) dot(d, v.x(hd.hz), v.y(hd.db), hd.g !== null);
    label(d, "100", v.x(100) + 2, h - 3);
    label(d, "1k", v.x(1000) + 2, h - 3);
    label(d, "10k", v.x(10000) + 2, h - 3);
  } else if (device === "comp") {
    const v = compView(w, h);
    grid(d, [-48, -36, -24, -12].map(v.x), [-48, -36, -24, -12, 0].map(v.y));
    dashedDiagonal(d, 0, v.y(-60), w, v.y(0));
    const points: [number, number][] = [];
    for (let db = -60; db <= 0; db += 0.5) points.push([v.x(db), v.y(compOutDb(p, db))]);
    curve(d, points, h);
    d.ctx.fillStyle = d.c.fx;
    d.ctx.fillRect(Math.round(v.x(p("threshold"))), 0, 1, h);
    label(d, `${p("threshold")} dB`, v.x(p("threshold")) + 3, 10);
    label(d, `${p("ratio")}:1`, w - 12, h - 3, "right");
    if (meter) {
      // Where the sound is on the curve now, and how far it is being turned down (the bar at the right).
      if (Number.isFinite(meter.inDb) && meter.inDb > -60) {
        const x = v.x(Math.min(0, meter.inDb));
        d.ctx.fillStyle = d.c.strong;
        d.ctx.beginPath();
        d.ctx.arc(x, v.y(compOutDb(p, Math.min(0, meter.inDb))), 3.5, 0, Math.PI * 2);
        d.ctx.fill();
      }
      const gr = Math.min(24, Math.max(0, -meter.reductionDb));
      d.ctx.fillStyle = d.c.line;
      d.ctx.fillRect(w - 6, 0, 6, h);
      d.ctx.fillStyle = d.c.hot;
      d.ctx.fillRect(w - 6, 0, 6, (gr / 24) * h);
    }
  } else if (device === "delay") {
    const v = delayView(w, h, bpm);
    const beat = 60 / bpm;
    grid(
      d,
      Array.from({ length: 7 }, (_, i) => v.x((i + 1) * beat)),
      [0.25, 0.5, 0.75].map((l) => v.y(l)),
    );
    const bar = (at: number, level: number, color: string, grab: boolean) => {
      const x = Math.round(v.x(at));
      d.ctx.fillStyle = color;
      d.ctx.fillRect(x - 1, Math.round(v.y(level)), 3, Math.ceil(level * h));
      if (grab) dot(d, x + 0.5, v.y(level), true);
    };
    bar(0, 1 - p("mix") / 100, d.c.text, false);
    const taps = delayTaps(p, bpm).filter((t) => t.at <= v.span);
    taps.forEach((t, i) => bar(t.at, t.level, d.c.fx, i === 0));
    label(d, `${taps.length} echo${taps.length === 1 ? "" : "es"} in 8 beats`, w - 3, 10, "right");
  } else if (device === "reverb") {
    const v = reverbView(w, h, span);
    grid(
      d,
      Array.from({ length: Math.floor(span) }, (_, i) => v.x(i + 1)),
      [h / 2],
    );
    // The tail: a smooth shape, silent for the pre-delay, then fading over the decay (its outline is
    // the level, square-rooted so the quiet end stays visible). The brighter core is the top end the
    // damping lets through. Each handle says what it sets. (The noise-textured impulse drawn here
    // before looked like an unrelated audio file: owner, 28 Nov 2026.)
    const mid = h / 2;
    const wet = Math.max(0.01, p("mix") / 100);
    const bright = Math.max(0.15, Math.min(1, p("damp") / 16000));
    const shape = (scale: number) => {
      d.ctx.beginPath();
      d.ctx.moveTo(0, mid);
      for (let x = 0; x <= w; x += 2)
        d.ctx.lineTo(x, mid - Math.sqrt(reverbLevel(p, v.seconds(x)) / wet) * (mid - 3) * scale);
      for (let x = w; x >= 0; x -= 2)
        d.ctx.lineTo(x, mid + Math.sqrt(reverbLevel(p, v.seconds(x)) / wet) * (mid - 3) * scale);
      d.ctx.closePath();
    };
    shape(1);
    d.ctx.fillStyle = d.c.fx;
    d.ctx.globalAlpha = 0.28;
    d.ctx.fill();
    d.ctx.globalAlpha = 1;
    d.ctx.strokeStyle = d.c.fx;
    d.ctx.lineWidth = 1.25;
    d.ctx.stroke();
    shape(bright * 0.75);
    d.ctx.globalAlpha = 0.5;
    d.ctx.fill();
    d.ctx.globalAlpha = 1;
    const pre = p("predelay") / 1000;
    const end = pre + p("decay") / 1000;
    d.ctx.fillStyle = d.c.line;
    d.ctx.fillRect(Math.round(v.x(pre)), 0, 1, h);
    d.ctx.fillRect(Math.round(v.x(end)), 0, 1, h);
    dot(d, v.x(pre), mid, false);
    dot(d, v.x(end), mid, false);
    label(d, `pre-delay ${Math.round(p("predelay"))} ms`, v.x(pre) + 6, 10);
    label(
      d,
      `decay ${(p("decay") / 1000).toFixed(1)} s`,
      Math.min(w - 3, v.x(end) - 6),
      h - 14,
      "right",
    );
    label(
      d,
      `mix ${Math.round(p("mix"))} % · damping ${Math.round(p("damp") / 100) / 10} kHz`,
      w - 3,
      h - 3,
      "right",
    );
  } else if (device === "sat") {
    const yOf = (o: number) => (0.5 - Math.max(-1.2, Math.min(1.2, o)) / 2.4) * h;
    grid(
      d,
      [0.25, 0.5, 0.75].map((f) => f * w),
      [1, 0.5, 0, -0.5, -1].map(yOf),
    );
    dashedDiagonal(d, 0, yOf(-1), w, yOf(1));
    const points: [number, number][] = [];
    for (let i = 0; i <= 100; i++) points.push([(i / 100) * w, yOf(satOut(p, (i / 100) * 2 - 1))]);
    curve(d, points, h / 2);
    label(d, `drive ${Math.round(p("drive"))} %`, 3, 10);
  } else if (device === "clip") {
    // Input against output, as the saturation's; dashed lines at the ceiling, above and below.
    const v = clipView(w, h);
    grid(
      d,
      [0.25, 0.5, 0.75].map((f) => f * w),
      [1, 0.5, 0, -0.5, -1].map(v.y),
    );
    dashedDiagonal(d, 0, v.y(-1), w, v.y(1));
    const ceiling = 10 ** ((p("ceiling") + p("output")) / 20);
    d.ctx.setLineDash([4, 3]);
    d.ctx.strokeStyle = d.c.fx;
    d.ctx.lineWidth = 1;
    for (const y of [v.y(ceiling), v.y(-ceiling)]) {
      d.ctx.beginPath();
      d.ctx.moveTo(0, Math.round(y) + 0.5);
      d.ctx.lineTo(w, Math.round(y) + 0.5);
      d.ctx.stroke();
    }
    d.ctx.setLineDash([]);
    const points: [number, number][] = [];
    for (let i = 0; i <= 160; i++) points.push([(i / 160) * w, v.y(clipOut(p, (i / 160) * 2 - 1))]);
    curve(d, points, h / 2);
    label(d, `ceiling ${p("ceiling")} dB`, 3, 10);
    label(d, `input +${p("gain")} dB · soft ${Math.round(p("soft"))} %`, w - 3, h - 3, "right");
  }
}

const HINT_NAME: Readonly<Record<string, string>> = {
  eq: "EQ",
  comp: "Compressor",
  delay: "Delay",
  reverb: "Reverb",
  sat: "Saturation",
  clip: "Clipper",
};

export function EffectDisplay({
  device,
  params,
  bpm,
  onPreview,
  onCommit,
  meter,
  spectrum,
}: {
  device: string;
  params: Params;
  bpm: number;
  /** Settings shown while a drag moves (null when it ends or is cancelled). */
  onPreview?: (patch: Patch | null) => void;
  /** The drag's result, the wheel or a reset: saved as one edit. */
  onCommit?: (patch: Patch) => void;
  /** Live activity (the compressor), read every frame while it is shown. */
  meter?: () => Meter;
  /** The output's spectrum (the EQ, while its card is open), read every frame while it is shown. */
  spectrum?: () => Spectrum;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{
    move: Move;
    last: Patch | null;
    span: number;
    x0: number;
    y0: number;
  } | null>(null);
  /** What the drag is setting, shown over the picture while it moves. */
  const [readout, setReadout] = useState<string | null>(null);
  /** The reverb's time scale is held while you drag, so the end stays under the pointer. */
  const [heldSpan, setHeldSpan] = useState<number | null>(null);
  const now = useRef({ params, bpm, device, onCommit, heldSpan });
  now.current = { params, bpm, device, onCommit, heldSpan };

  // Draw: once per change, or every frame while there is live activity to show.
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    let frame = 0;
    const paint = () => {
      const dpr = window.devicePixelRatio || 1;
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (!w || !h) return;
      if (el.width !== Math.round(w * dpr) || el.height !== Math.round(h * dpr)) {
        el.width = Math.round(w * dpr);
        el.height = Math.round(h * dpr);
      }
      const ctx = el.getContext("2d")!;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const css = getComputedStyle(el);
      const v = (n: string) => css.getPropertyValue(n).trim();
      ctx.font = `9px ${v("--font-mono")}`;
      ctx.textBaseline = "alphabetic";
      ctx.clearRect(0, 0, w, h);
      const span = heldSpan ?? reverbSpan(params);
      drawDevice(
        device,
        {
          ctx,
          w,
          h,
          c: {
            fx: v("--fx"),
            line: v("--line"),
            text: v("--text-dim"),
            strong: v("--text-strong"),
            hot: v("--meter-high"),
          },
        },
        params,
        bpm,
        span,
        meter?.() ?? null,
        spectrum?.() ?? null,
      );
      if (meter || spectrum) frame = requestAnimationFrame(paint);
    };
    paint();
    return () => cancelAnimationFrame(frame);
  }, [device, params, bpm, meter, spectrum, heldSpan]);

  // The wheel: a native listener, because React's are passive and couldn't stop the panel scrolling.
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const n = now.current;
      const g = gesturesFor(
        n.device,
        n.params,
        el.clientWidth,
        el.clientHeight,
        n.bpm,
        n.heldSpan ?? undefined,
      );
      const r = el.getBoundingClientRect();
      const patch = g?.wheel(e.clientX - r.left, e.clientY - r.top, e.deltaY < 0 ? 1 : -1);
      if (!patch) return;
      e.preventDefault();
      n.onCommit?.(patch);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const at = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top, w: r.width, h: r.height };
  };
  const g = gesturesFor(device, params, 1, 1, bpm);
  return (
    <div className="fxcard-picture">
      <canvas
        ref={canvas}
        className="fxcard-display"
        data-device={device}
        aria-hidden="true"
        onPointerDown={(e) => {
          if (e.button !== 0 || !onCommit) return;
          const { x, y, w, h } = at(e);
          const span = reverbSpan(params);
          const gestures = gesturesFor(device, params, w, h, bpm, span);
          if (e.altKey) {
            const patch = gestures?.reset(x, y);
            if (patch) onCommit(patch);
            return;
          }
          const move = gestures?.grab(x, y);
          if (!move) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { move, last: null, span, x0: x, y0: y };
          if (device === "reverb") setHeldSpan(span);
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          const { x, y } = at(e);
          if (!d) {
            // Over something you can grab: a grabbing hand; elsewhere, the plain pointer.
            const gestures = gesturesFor(
              device,
              params,
              e.currentTarget.clientWidth,
              e.currentTarget.clientHeight,
              bpm,
            );
            e.currentTarget.style.cursor = gestures?.grab(x, y) ? "grab" : "default";
            return;
          }
          // Shift: a quarter of the movement, for fine settings.
          const k = e.shiftKey ? 0.25 : 1;
          d.last = d.move(d.x0 + (x - d.x0) * k, d.y0 + (y - d.y0) * k);
          onPreview?.(d.last);
          setReadout(describe(device, d.last));
        }}
        onPointerUp={() => {
          const d = drag.current;
          drag.current = null;
          setHeldSpan(null);
          setReadout(null);
          onPreview?.(null);
          if (d?.last) onCommit?.(d.last);
        }}
        onPointerCancel={() => {
          drag.current = null;
          setHeldSpan(null);
          setReadout(null);
          onPreview?.(null);
        }}
        onDoubleClick={(e) => {
          // Double-click a point: back to its default (as Alt+click).
          const { x, y, w, h } = at(e as unknown as ReactPointerEvent<HTMLCanvasElement>);
          const patch = gesturesFor(device, params, w, h, bpm)?.reset(x, y);
          if (patch) onCommit?.(patch);
        }}
        {...hint(
          `${HINT_NAME[device] ?? "Effect"} picture`,
          g?.hint ? `${g.hint} · Shift: fine · double-click: reset` : undefined,
        )}
      />
      {readout && <span className="fxcard-readout">{readout}</span>}
    </div>
  );
}

/** The settings a drag is changing, in words: "1.80 kHz · +6.0 dB". */
function describe(device: string, patch: Patch): string {
  return Object.entries(patch)
    .map(([id, v]) => {
      const p = paramSpec(device, id);
      return p ? `${p.name} ${formatParam(p, v)}` : "";
    })
    .filter(Boolean)
    .join(" · ");
}
