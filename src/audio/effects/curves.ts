/**
 * What each mixer effect does, as numbers to draw (the effect cards in the Mixer). Pure functions,
 * so they are unit-tested (curves.test.ts); they follow the effects in ./index.ts.
 */
import { DELAY_BEATS } from "../../../shared/devices";
import { compGainDb } from "../dsp/gain";

type Params = (id: string) => number;

// ---------- EQ ----------

type Biquad = "highpass" | "lowpass" | "lowshelf" | "highshelf" | "peaking";

/**
 * A Web Audio BiquadFilterNode's gain in dB at `hz`, from the formulas in the Web Audio spec
 * (Audio EQ Cookbook): lowpass and highpass take Q in dB; shelves use slope 1; peaking takes Q.
 * The browser test checks these against Chrome's own getFrequencyResponse.
 */
export function biquadDb(type: Biquad, f0: number, q: number, gainDb: number, hz: number, rate: number): number {
  const A = 10 ** (gainDb / 40);
  const w0 = (2 * Math.PI * Math.min(f0, rate / 2)) / rate;
  const cos = Math.cos(w0);
  const sin = Math.sin(w0);
  let b0: number, b1: number, b2: number, a0: number, a1: number, a2: number;
  switch (type) {
    case "lowpass":
    case "highpass": {
      const alpha = sin / (2 * 10 ** (q / 20));
      const sign = type === "lowpass" ? 1 : -1;
      b1 = type === "lowpass" ? 1 - cos : -(1 + cos);
      b0 = b2 = (1 - sign * cos) / 2;
      a0 = 1 + alpha;
      a1 = -2 * cos;
      a2 = 1 - alpha;
      break;
    }
    case "peaking": {
      const alpha = sin / (2 * q);
      b0 = 1 + alpha * A;
      b1 = -2 * cos;
      b2 = 1 - alpha * A;
      a0 = 1 + alpha / A;
      a1 = -2 * cos;
      a2 = 1 - alpha / A;
      break;
    }
    default: {
      const alpha = (sin / 2) * Math.SQRT2;
      const s = 2 * Math.sqrt(A) * alpha;
      const k = type === "lowshelf" ? 1 : -1;
      b0 = A * (A + 1 - k * (A - 1) * cos + s);
      b1 = k * 2 * A * (A - 1 - k * (A + 1) * cos);
      b2 = A * (A + 1 - k * (A - 1) * cos - s);
      a0 = A + 1 + k * (A - 1) * cos + s;
      a1 = -k * 2 * (A - 1 + k * (A + 1) * cos);
      a2 = A + 1 + k * (A - 1) * cos - s;
    }
  }
  // |H(e^jw)| at w = 2π hz / rate.
  const w = (2 * Math.PI * hz) / rate;
  const c1 = Math.cos(w);
  const s1 = Math.sin(w);
  const c2 = Math.cos(2 * w);
  const s2 = Math.sin(2 * w);
  const nr = b0 + b1 * c1 + b2 * c2;
  const ni = -(b1 * s1 + b2 * s2);
  const dr = a0 + a1 * c1 + a2 * c2;
  const di = -(a1 * s1 + a2 * s2);
  return 10 * Math.log10((nr * nr + ni * ni) / (dr * dr + di * di));
}

/**
 * The cuts' resonance: -3.01 dB is Butterworth, flat with no bump at the corner (Web Audio's
 * default of 1 dB added a small one: effects cross-check change 8).
 */
export const EQ_CUT_Q = -3.0103;
/** Filters chained per cut for each Cut slope option: 12, 24, 48 dB per octave. */
export const EQ_CUT_STAGES = [1, 2, 4] as const;

/** The EQ's five bands, as the effect builds them; each cut is `stages` identical filters in a row. */
export const eqBands = (p: Params, rate: number) => {
  const top = rate / 2 - 100;
  const stages = EQ_CUT_STAGES[p("slope")] ?? 1;
  return [
    { type: "highpass", f: p("lowcut"), q: EQ_CUT_Q, g: 0, stages },
    { type: "lowshelf", f: p("lowf"), q: 1, g: p("low"), stages: 1 },
    { type: "peaking", f: p("midf"), q: p("q"), g: p("mid"), stages: 1 },
    { type: "highshelf", f: Math.min(top, p("highf")), q: 1, g: p("high"), stages: 1 },
    { type: "lowpass", f: Math.min(top, p("highcut")), q: EQ_CUT_Q, g: 0, stages },
  ] as const;
};

/** The whole EQ's gain in dB at `hz`: the bands' gains add up (a cut of n stages counts n times). */
export const eqDb = (p: Params, hz: number, rate = 48000) =>
  eqBands(p, rate).reduce((sum, b) => sum + b.stages * biquadDb(b.type, b.f, b.q, b.g, hz, rate), 0);

/** `n` frequencies spread evenly on a log scale from 20 Hz to 20 kHz, for the EQ's picture. */
export const logFrequencies = (n: number) => Array.from({ length: n }, (_, i) => 20 * 1000 ** (i / (n - 1)));

// ---------- Compressor ----------

/** The compressor's knee (dB), as the effect sets it. */
export const COMP_KNEE = 6;

/**
 * Output level (dB) for a steady input level (dB): flat below the knee, `ratio` above it, a soft
 * bend across the knee, plus makeup. The compressor that processes the sound uses the same gain
 * computer (../dsp/gain.ts), so the picture is what is heard.
 */
export function compOutDb(p: Params, inDb: number): number {
  return inDb + compGainDb(inDb, p("threshold"), p("ratio"), COMP_KNEE) + p("makeup");
}

// ---------- Delay ----------

/** The echoes: when (seconds after the sound) and how loud (0–1), until they fall below -48 dB. */
export function delayTaps(p: Params, bpm: number): { at: number; level: number }[] {
  const seconds = Math.min(4, ((DELAY_BEATS[p("time")] ?? 1) * 60) / bpm);
  const fb = p("feedback") / 100;
  const wet = p("mix") / 100;
  const taps: { at: number; level: number }[] = [];
  for (let n = 1, level = wet; level > 0.004 && n <= 32; n++, level *= fb) taps.push({ at: n * seconds, level });
  return taps;
}

/**
 * How long a delay rings after the music stops, for rendering: until its echoes fall below
 * -60 dB, at most 20 s (100 % feedback). Exports used to cut every delay at 2 s (change 5).
 */
export function delayTail(p: Params, bpm: number): number {
  const seconds = Math.min(4, ((DELAY_BEATS[p("time")] ?? 1) * 60) / bpm);
  const fb = Math.min(1, p("feedback") / 100);
  if (fb <= 0.001) return seconds;
  if (fb >= 0.999) return 20;
  return Math.min(20, seconds * (Math.log(0.001) / Math.log(fb) + 1));
}

// ---------- Reverb ----------

/** The reverb's level (0–1) `t` seconds after a sound: silent for the pre-delay, then -60 dB over the decay. */
export function reverbLevel(p: Params, t: number): number {
  const pre = p("predelay") / 1000;
  const decay = p("decay") / 1000;
  if (t < pre) return 0;
  return ((p("mix") / 100) * Math.exp((-6.9 * (t - pre)) / decay));
}

// ---------- Clipper ----------

/**
 * The clipper's shape for a level `x` (linear) and a ceiling `c` (linear): untouched up to the
 * knee, never past the ceiling. Softness 0 is a hard clip at the ceiling; higher softness starts
 * bending earlier (at most at 10 % of the ceiling) and reaches the ceiling smoothly.
 */
export function clipShape(x: number, c: number, soft: number): number {
  const knee = c * (1 - Math.max(0, Math.min(100, soft)) / 100 * 0.9);
  const a = Math.abs(x);
  if (a <= knee) return x;
  const room = c - knee;
  const y = room > 0 ? knee + room * Math.tanh((a - knee) / room) : c;
  return Math.sign(x) * Math.min(c, y);
}

/** The clipper's output for an input from -1 to 1: input gain, the shape, output gain. */
export function clipOut(p: Params, x: number): number {
  const pre = 10 ** (p("gain") / 20);
  const c = 10 ** (p("ceiling") / 20);
  return 10 ** (p("output") / 20) * clipShape(x * pre, c, p("soft"));
}

// ---------- Saturation ----------

/** How far the saturation's curve reaches: inputs up to 4 (+12 dB) bend smoothly, with no corner. */
export const SAT_RANGE = 4;

/**
 * The saturation's curve: `x` in, as the effect shapes it. 0 Tube (tanh), 1 Tape (softer, rounding
 * sooner), 2 Hard (flat at the top). Normalised so that 1 comes out at 1. Before 30 Nov 2026 the
 * curve stopped at ±1, so driven peaks hit a hard corner and aliased (effects change 7).
 */
export function satShape(shape: number, k: number, x: number): number {
  if (shape === 2) return Math.max(-1, Math.min(1, k * x)) / Math.min(1, k);
  if (shape === 1) return ((k * x) / (1 + Math.abs(k * x))) * ((1 + k) / k);
  return Math.tanh(k * x) / Math.tanh(k);
}

/** The saturation's output for an input from -1 to 1 (wet only), as the effect's gains and curve. */
export function satOut(p: Params, x: number): number {
  const drive = p("drive");
  const k = 0.5 + (drive / 100) * 6;
  const pre = 1 + drive / 50;
  const post = 10 ** (p("output") / 20) / (1 + drive / 100);
  const into = Math.max(-SAT_RANGE, Math.min(SAT_RANGE, x * pre));
  return post * satShape(p("shape"), k, into);
}
