/**
 * Where things sit on each effect card's picture, and what dragging there changes (FL's Parametric
 * EQ 2 grammar: drag a band's point for frequency and gain, wheel for its width, Alt+click to
 * reset it). Pure, so it is unit-tested (effectGeometry.test.ts); EffectDisplay draws and handles
 * the pointer with it, so a point is grabbed exactly where it is drawn.
 */
import { DELAY_BEATS, paramSpec, readParam } from "../../shared/devices";
import { COMP_KNEE, compOutDb, eqBands } from "../audio/effects/curves";

export type Params = (id: string) => number;
export type Patch = Record<string, number>;

/** A drag that has started: give it the pointer's position, get the settings to show and commit. */
export type Move = (x: number, y: number) => Patch;

export interface Gestures {
  /** What pressing here grabs (null: nothing). */
  grab(x: number, y: number): Move | null;
  /** The wheel here (dir +1 up, -1 down): settings to commit, or null. */
  wheel(x: number, y: number, dir: 1 | -1): Patch | null;
  /** Alt+click here: settings back to their defaults, or null. */
  reset(x: number, y: number): Patch | null;
  /** What the hint bar says over the picture. */
  readonly hint: string;
}

const clampTo = (device: string, id: string, v: number) => readParam(paramSpec(device, id)!, v);
const def = (device: string, id: string) => paramSpec(device, id)!.def;
/** A wheel notch: `next`, but always at least one step from `now`, so rounding never swallows it. */
const nudge = (device: string, id: string, now: number, next: number, dir: 1 | -1) => {
  const v = clampTo(device, id, next);
  return v !== now ? v : clampTo(device, id, now + (paramSpec(device, id)!.step ?? 1) * dir);
};
const near = (ax: number, ay: number, bx: number, by: number, r: number) => (ax - bx) ** 2 + (ay - by) ** 2 <= r * r;
/** How close (px) the pointer has to be to grab a point. */
export const GRAB_PX = 12;

// ---------- EQ ----------

/** 20 Hz–20 kHz on a log scale across; ±18 dB up and down. */
export const eqView = (w: number, h: number) => ({
  x: (hz: number) => (Math.log(hz / 20) / Math.log(1000)) * w,
  hz: (x: number) => 20 * 1000 ** (Math.max(0, Math.min(w, x)) / w),
  y: (db: number) => (0.5 - Math.max(-18, Math.min(18, db)) / 36) * h,
  db: (y: number) => (0.5 - y / h) * 36,
});

/** The EQ's points: the cuts (frequency only) and the three bands (frequency and gain). */
export const eqHandles = (p: Params, rate = 48000) => {
  const [lowcut, low, mid, high, highcut] = eqBands(p, rate);
  return [
    { band: "lowcut", f: "lowcut", g: null, hz: lowcut.f, db: 0 },
    { band: "low", f: "lowf", g: "low", hz: low.f, db: low.g },
    { band: "mid", f: "midf", g: "mid", hz: mid.f, db: mid.g },
    { band: "high", f: "highf", g: "high", hz: high.f, db: high.g },
    { band: "highcut", f: "highcut", g: null, hz: highcut.f, db: 0 },
  ] as const;
};

function eqGestures(p: Params, w: number, h: number): Gestures {
  const v = eqView(w, h);
  const at = (x: number, y: number) => {
    let best: ReturnType<typeof eqHandles>[number] | null = null;
    let dist = GRAB_PX * GRAB_PX;
    for (const hd of eqHandles(p)) {
      const d = (v.x(hd.hz) - x) ** 2 + (v.y(hd.db) - y) ** 2;
      if (d <= dist) [best, dist] = [hd, d];
    }
    return best;
  };
  return {
    grab(x, y) {
      const hd = at(x, y);
      if (!hd) return null;
      return (mx, my) => ({
        [hd.f]: clampTo("eq", hd.f, v.hz(mx)),
        ...(hd.g ? { [hd.g]: clampTo("eq", hd.g, v.db(my)) } : {}),
      });
    },
    wheel(x, y, dir) {
      // Only the middle band has a width; up makes it narrower, as FL's.
      if (at(x, y)?.band !== "mid") return null;
      return { q: nudge("eq", "q", p("q"), p("q") * 1.15 ** dir, dir) };
    },
    reset(x, y) {
      const hd = at(x, y);
      if (!hd) return null;
      return { [hd.f]: def("eq", hd.f), ...(hd.g ? { [hd.g]: def("eq", hd.g) } : {}), ...(hd.band === "mid" ? { q: def("eq", "q") } : {}) };
    },
    hint: "drag a point: frequency and gain · wheel on the middle point: width · Alt+click a point: reset",
  };
}

// ---------- Compressor ----------

/** Input -60–0 dB across; output -60–+12 dB up. */
export const compView = (w: number, h: number) => ({
  x: (db: number) => ((db + 60) / 60) * w,
  inDb: (x: number) => (x / w) * 60 - 60,
  y: (db: number) => (1 - (Math.max(-60, Math.min(12, db)) + 60) / 72) * h,
  outDb: (y: number) => (1 - y / h) * 72 - 60,
});

function compGestures(p: Params, w: number, h: number): Gestures {
  const v = compView(w, h);
  const t = p("threshold");
  return {
    grab(x, y) {
      // On the threshold line: move it.
      if (Math.abs(x - v.x(t)) <= GRAB_PX / 2) return (mx) => ({ threshold: clampTo("comp", "threshold", v.inDb(mx)) });
      // Right of it, on the curve: the slope (ratio). The curve's end at 0 dB in follows the pointer.
      if (x > v.x(t) && Math.abs(y - v.y(compOutDb(p, v.inDb(x)))) <= GRAB_PX)
        return (_mx, my) => {
          const out = v.outDb(my) - p("makeup");
          const ratio = out > t ? -t / (out - t) : 20;
          return { ratio: clampTo("comp", "ratio", ratio) };
        };
      // Left of it, on the curve: makeup (lifts the whole curve).
      if (x < v.x(t) && Math.abs(y - v.y(compOutDb(p, v.inDb(x)))) <= GRAB_PX)
        return (mx, my) => ({ makeup: clampTo("comp", "makeup", v.outDb(my) - v.inDb(mx)) });
      return null;
    },
    wheel: (_x, _y, dir) => ({ ratio: nudge("comp", "ratio", p("ratio"), p("ratio") * 1.12 ** dir, dir) }),
    reset: () => ({ threshold: def("comp", "threshold"), ratio: def("comp", "ratio"), makeup: def("comp", "makeup") }),
    hint: "drag the line: threshold · drag the curve right of it: ratio, left of it: makeup · wheel: ratio · Alt+click: reset",
  };
}

/** The knee's half-width in dB, for drawing. */
export const COMP_HALF_KNEE = COMP_KNEE / 2;

// ---------- Delay ----------

/** The picture always spans 8 beats, so the echoes stay put under the pointer while you drag. */
export const delayView = (w: number, h: number, bpm: number) => {
  const span = (8 * 60) / bpm;
  return {
    span,
    x: (s: number) => (s / span) * w,
    seconds: (x: number) => (x / w) * span,
    y: (level: number) => (1 - Math.max(0, Math.min(1, level))) * h,
    level: (y: number) => 1 - y / h,
  };
};

/** The delay time option nearest to `seconds` at this tempo. */
export const nearestDelayTime = (seconds: number, bpm: number) => {
  let best = 0;
  DELAY_BEATS.forEach((b, i) => {
    if (Math.abs((b * 60) / bpm - seconds) < Math.abs((DELAY_BEATS[best]! * 60) / bpm - seconds)) best = i;
  });
  return best;
};

function delayGestures(p: Params, w: number, h: number, bpm: number): Gestures {
  const v = delayView(w, h, bpm);
  const step = (DELAY_BEATS[p("time")] ?? 1) * 60 / bpm;
  const mix = p("mix") / 100;
  const fb = p("feedback") / 100;
  return {
    grab(x, y) {
      // The first echo: when (snaps to the time options) and how loud (mix).
      if (near(x, y, v.x(step), v.y(mix), GRAB_PX) || (Math.abs(x - v.x(step)) <= GRAB_PX / 2 && y > v.y(mix)))
        return (mx, my) => ({ time: nearestDelayTime(v.seconds(mx), bpm), mix: clampTo("delay", "mix", v.level(my) * 100) });
      // A later echo: its height sets the feedback (each echo this much quieter than the last).
      for (let n = 2, level = mix * fb; n <= 32 && level > 0.004; n++, level *= fb)
        if (Math.abs(x - v.x(n * step)) <= GRAB_PX / 2)
          return (_mx, my) => ({ feedback: clampTo("delay", "feedback", mix > 0 ? (Math.max(0, v.level(my)) / mix) ** (1 / (n - 1)) * 100 : fb * 100) });
      return null;
    },
    wheel: (_x, _y, dir) => ({ feedback: clampTo("delay", "feedback", p("feedback") + 5 * dir) }),
    reset: () => ({ time: def("delay", "time"), feedback: def("delay", "feedback"), mix: def("delay", "mix") }),
    hint: "drag the first echo: time and mix · drag a later echo: feedback · wheel: feedback · Alt+click: reset",
  };
}

// ---------- Reverb ----------

/** The picture spans `span` seconds (fixed while you drag); the impulse is drawn at full height whatever the mix. */
export const reverbView = (w: number, h: number, span: number) => ({
  span,
  x: (s: number) => (s / span) * w,
  seconds: (x: number) => (Math.max(0, x) / w) * span,
});
/** A span that fits the reverb with room to drag it longer. */
export const reverbSpan = (p: Params) => Math.max(1, (p("predelay") / 1000 + p("decay") / 1000) * 1.4);

function reverbGestures(p: Params, w: number, h: number, span: number): Gestures {
  const v = reverbView(w, h, span);
  const pre = p("predelay") / 1000;
  const end = pre + p("decay") / 1000;
  return {
    grab(x, y) {
      // The start (pre-delay) and the end of the tail (decay), as Hybrid Reverb's impulse display.
      if (Math.abs(x - v.x(pre)) <= GRAB_PX / 2) return (mx) => ({ predelay: clampTo("reverb", "predelay", v.seconds(mx) * 1000) });
      if (Math.abs(x - v.x(end)) <= GRAB_PX) return (mx) => ({ decay: clampTo("reverb", "decay", (v.seconds(mx) - pre) * 1000) });
      // Anywhere in the tail: drag up for more mix, down for less (100 % over the picture's height).
      const from = p("mix");
      if (x > v.x(pre) && x < v.x(end)) return (_mx, my) => ({ mix: clampTo("reverb", "mix", from + ((y - my) / h) * 100) });
      return null;
    },
    wheel: (_x, _y, dir) => ({ damp: nudge("reverb", "damp", p("damp"), p("damp") * 1.12 ** dir, dir) }),
    reset: () => ({ decay: def("reverb", "decay"), predelay: def("reverb", "predelay"), mix: def("reverb", "mix"), damp: def("reverb", "damp") }),
    hint: "drag the start: pre-delay · drag the end: decay · drag the tail up or down: mix · wheel: damping · Alt+click: reset",
  };
}

// ---------- Saturation ----------

function satGestures(p: Params, _w: number, h: number): Gestures {
  return {
    grab(_x, y) {
      // Up drives harder, down softer: 100 % over the picture's height.
      const from = p("drive");
      return (_mx, my) => ({ drive: clampTo("sat", "drive", from + ((y - my) / h) * 100) });
    },
    wheel: (_x, _y, dir) => ({ output: clampTo("sat", "output", p("output") + dir) }),
    reset: () => ({ drive: def("sat", "drive"), output: def("sat", "output") }),
    hint: "drag up or down: drive · wheel: output · Alt+click: reset",
  };
}

// ---------- Clipper ----------

/** Input -1–1 across, output -1.2–1.2 up (as the saturation's). */
export const clipView = (w: number, h: number) => ({
  y: (o: number) => (0.5 - Math.max(-1.2, Math.min(1.2, o)) / 2.4) * h,
  level: (y: number) => (0.5 - y / h) * 2.4,
});

function clipGestures(p: Params, w: number, h: number): Gestures {
  const v = clipView(w, h);
  const post = 10 ** (p("output") / 20);
  const ceiling = 10 ** (p("ceiling") / 20) * post;
  return {
    grab(_x, y) {
      // On the ceiling's line (top or bottom): move the ceiling.
      if (Math.abs(y - v.y(ceiling)) <= GRAB_PX / 2 || Math.abs(y - v.y(-ceiling)) <= GRAB_PX / 2)
        return (_mx, my) => ({ ceiling: clampTo("clip", "ceiling", 20 * Math.log10(Math.max(1e-3, Math.abs(v.level(my))) / post)) });
      // Elsewhere: up drives into it harder (24 dB over the picture's height).
      const from = p("gain");
      return (_mx, my) => ({ gain: clampTo("clip", "gain", from + ((y - my) / h) * 24) });
    },
    wheel: (_x, _y, dir) => ({ soft: clampTo("clip", "soft", p("soft") + 10 * dir) }),
    reset: () => ({ gain: def("clip", "gain"), ceiling: def("clip", "ceiling"), soft: def("clip", "soft"), output: def("clip", "output") }),
    hint: "drag a dashed line: ceiling · drag elsewhere up or down: input · wheel: softness · Alt+click: reset",
  };
}

/** The gestures for a device's picture at this size. `span` fixes the reverb's time scale during a drag. */
export function gesturesFor(device: string, p: Params, w: number, h: number, bpm: number, span?: number): Gestures | null {
  switch (device) {
    case "eq":
      return eqGestures(p, w, h);
    case "comp":
      return compGestures(p, w, h);
    case "delay":
      return delayGestures(p, w, h, bpm);
    case "reverb":
      return reverbGestures(p, w, h, span ?? reverbSpan(p));
    case "sat":
      return satGestures(p, w, h);
    case "clip":
      return clipGestures(p, w, h);
    default:
      return null;
  }
}
