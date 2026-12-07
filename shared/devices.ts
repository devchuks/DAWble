/**
 * Every instrument and effect, described once (docs/06-audio-engine.md#devices): its id, name,
 * kind and parameter list. No Web Audio code here, so the server can validate stored parameter
 * values; the sound itself is in `src/audio/devices/`, one file per device, and a test checks the
 * two lists match.
 *
 * Who reads the parameter list: the server repair (ranges), the Channel settings popup and mixer
 * (knobs), the audio devices (values) and automation (targets).
 *
 * A device's parameters are stored per channel as `"{ch}.{device}.{param}"` in the `channels`
 * map (effects: per mixer slot), so switching a channel's instrument and back keeps the old
 * settings. A missing key means the default.
 */

export interface ParamSpec {
  /** Short id used in stored keys: lower-case letters and digits. */
  readonly id: string;
  readonly name: string;
  readonly unit: "" | "%" | "dB" | "Hz" | "ms" | "st" | "ct" | "x";
  readonly min: number;
  readonly max: number;
  readonly def: number;
  /** Rounding step: 1 for whole numbers. */
  readonly step: number;
  /** How a knob maps to the range: "exp" for frequencies and times. Default linear. */
  readonly curve?: "linear" | "exp";
  /** A choice: the value is the index into this list. */
  readonly options?: readonly string[];
}

export interface DeviceSpec {
  readonly id: string;
  readonly name: string;
  readonly kind: "instrument" | "effect";
  /** Instruments: mix level in dB; a channel's volume at 100 % is this level. */
  readonly level?: number;
  readonly params: readonly ParamSpec[];
}

const ms = (id: string, name: string, min: number, max: number, def: number): ParamSpec => ({
  id,
  name,
  unit: "ms",
  min,
  max,
  def,
  step: 1,
  curve: "exp",
});
const hz = (id: string, name: string, min: number, max: number, def: number): ParamSpec => ({
  id,
  name,
  unit: "Hz",
  min,
  max,
  def,
  step: 1,
  curve: "exp",
});
const pct = (id: string, name: string, def: number, min = 0, max = 100): ParamSpec => ({
  id,
  name,
  unit: "%",
  min,
  max,
  def,
  step: 1,
});

/** The built-in synth instruments. Defaults give the sounds DAWble has always had. */
export const INSTRUMENT_SPECS = [
  {
    id: "kick",
    name: "Kick",
    kind: "instrument",
    level: 0,
    params: [ms("decay", "Decay", 60, 2000, 420), hz("pitch", "Pitch", 60, 400, 160), pct("click", "Click", 30)],
  },
  {
    id: "clap",
    name: "Clap",
    kind: "instrument",
    level: -3,
    params: [ms("decay", "Decay", 40, 1500, 220), hz("tone", "Tone", 300, 6000, 1500)],
  },
  {
    id: "hat",
    name: "Hat",
    kind: "instrument",
    level: -9,
    params: [ms("decay", "Decay", 15, 1000, 55), hz("tone", "Tone", 2000, 14000, 7000)],
  },
  {
    id: "bass",
    name: "808",
    kind: "instrument",
    level: -2,
    params: [ms("decay", "Decay", 50, 4000, 400), pct("drive", "Drive", 50), ms("glide", "Glide", 0, 1000, 0)],
  },
  {
    id: "keys",
    name: "Keys",
    kind: "instrument",
    level: -6,
    params: [hz("bright", "Brightness", 400, 12000, 4200), ms("release", "Release", 10, 3000, 90)],
  },
  {
    // A playable subtractive synth (openDAW (andremichelle)'s Vaporisateur set, reduced).
    id: "synth",
    name: "Synth",
    kind: "instrument",
    level: -9,
    params: [
      { id: "wave1", name: "Osc 1", unit: "", min: 0, max: 3, def: 0, step: 1, options: ["Saw", "Square", "Triangle", "Sine"] },
      { id: "wave2", name: "Osc 2", unit: "", min: 0, max: 3, def: 1, step: 1, options: ["Saw", "Square", "Triangle", "Sine"] },
      { id: "semi2", name: "Osc 2 pitch", unit: "st", min: -24, max: 24, def: 0, step: 1 },
      { id: "fine2", name: "Osc 2 fine", unit: "ct", min: -50, max: 50, def: 7, step: 1 },
      pct("mix", "Osc mix", 50),
      { id: "unison", name: "Unison", unit: "", min: 1, max: 5, def: 1, step: 1 },
      { id: "spread", name: "Unison detune", unit: "ct", min: 0, max: 50, def: 12, step: 1 },
      hz("cutoff", "Cutoff", 50, 18000, 3000),
      { id: "res", name: "Resonance", unit: "x", min: 0.5, max: 20, def: 1, step: 0.1, curve: "exp" },
      pct("envamt", "Filter env", 40, -100, 100),
      ms("fdecay", "Filter decay", 5, 5000, 400),
      ms("attack", "Attack", 0, 3000, 5),
      ms("decay", "Decay", 1, 5000, 300),
      pct("sustain", "Sustain", 70),
      ms("release", "Release", 1, 5000, 200),
      { id: "lforate", name: "LFO rate", unit: "Hz", min: 0.1, max: 20, def: 4, step: 0.1, curve: "exp" },
      pct("lfoamt", "LFO to cutoff", 0),
      ms("glide", "Glide", 0, 1000, 0),
    ],
  },
  {
    // FL's Sampler channel. Start and end trim the sample (FL's Trim sets them to cut silence);
    // Gate: Off plays to the end (one-shot), On stops when the note ends, Loop repeats while held.
    id: "sampler",
    name: "Sampler",
    kind: "instrument",
    level: -3,
    params: [
      // Hundredths of a percent: whole percents were 6 s apart on a 10-minute sample (finding 56).
      { ...pct("start", "Start", 0), step: 0.01 },
      { ...pct("end", "End", 100), step: 0.01 },
      ms("attack", "Attack", 0, 2000, 0),
      ms("decay", "Decay", 1, 5000, 5000),
      pct("sustain", "Sustain", 100),
      ms("release", "Release", 1, 5000, 20),
      { id: "reverse", name: "Reverse", unit: "", min: 0, max: 1, def: 0, step: 1, options: ["Off", "On"] },
      { id: "gate", name: "Gate", unit: "", min: 0, max: 2, def: 0, step: 1, options: ["Off", "On", "Loop"] },
      { id: "voice", name: "Voices", unit: "", min: 0, max: 1, def: 0, step: 1, options: ["Poly", "Mono"] },
    ],
  },
  // More instruments (30 Nov 2026, the owner: "we need more instruments").
  {
    // Two-operator FM: electric pianos, bells, mallets (presets in instrumentPresets.ts).
    id: "fm",
    name: "FM",
    kind: "instrument",
    level: -6,
    params: [
      { id: "ratio", name: "Ratio", unit: "x", min: 0.5, max: 12, def: 1, step: 0.5 },
      pct("amount", "FM amount", 35),
      ms("fmdecay", "FM decay", 10, 5000, 600),
      ms("attack", "Attack", 1, 2000, 2),
      ms("decay", "Decay", 10, 8000, 1500),
      pct("sustain", "Sustain", 30),
      ms("release", "Release", 10, 5000, 300),
    ],
  },
  {
    // Karplus-Strong string: guitar, harp, koto.
    id: "pluck",
    name: "Pluck",
    kind: "instrument",
    level: -4,
    params: [pct("tone", "Tone", 60), ms("decay", "Decay", 100, 8000, 1500), ms("release", "Release", 10, 3000, 400)],
  },
  {
    id: "pad",
    name: "Pad",
    kind: "instrument",
    level: -10,
    params: [
      hz("cutoff", "Cutoff", 200, 12000, 2200),
      { id: "detune", name: "Detune", unit: "ct", min: 0, max: 50, def: 14, step: 1 },
      ms("attack", "Attack", 5, 5000, 400),
      ms("release", "Release", 20, 8000, 1200),
      pct("sub", "Sub", 20),
      pct("width", "Width", 70),
    ],
  },
  {
    // Drawbar organ: 16', 8', 4' and the upper footages, percussion, key click, vibrato.
    id: "organ",
    name: "Organ",
    kind: "instrument",
    level: -8,
    params: [
      pct("sub", "16'", 60),
      pct("main", "8'", 100),
      pct("octave", "4'", 50),
      pct("upper", "2⅔' + 2'", 30),
      pct("perc", "Percussion", 30),
      pct("click", "Click", 25),
      pct("vibrato", "Vibrato", 20),
    ],
  },
  {
    id: "snare",
    name: "Snare",
    kind: "instrument",
    level: -3,
    params: [ms("decay", "Decay", 40, 1500, 200), hz("tone", "Tone", 1000, 10000, 3500), pct("snappy", "Snappy", 60)],
  },
  {
    id: "ohat",
    name: "Open hat",
    kind: "instrument",
    level: -10,
    params: [ms("decay", "Decay", 15, 2000, 420), hz("tone", "Tone", 2000, 14000, 6500)],
  },
  {
    id: "tom",
    name: "Tom",
    kind: "instrument",
    level: -2,
    params: [ms("decay", "Decay", 60, 2000, 380), hz("pitch", "Pitch", 50, 400, 120), pct("drop", "Pitch drop", 40)],
  },
  {
    id: "rim",
    name: "Rim",
    kind: "instrument",
    level: -8,
    params: [ms("decay", "Decay", 10, 300, 45), hz("tone", "Tone", 500, 5000, 1700)],
  },
  {
    id: "shaker",
    name: "Shaker",
    kind: "instrument",
    level: -10,
    params: [ms("decay", "Decay", 20, 600, 90), hz("tone", "Tone", 2000, 12000, 6500)],
  },
  {
    id: "crash",
    name: "Crash",
    kind: "instrument",
    level: -12,
    params: [ms("decay", "Decay", 300, 6000, 2000), hz("tone", "Tone", 2000, 12000, 5000)],
  },
] as const satisfies readonly DeviceSpec[];

export type Instrument = (typeof INSTRUMENT_SPECS)[number]["id"];

/** The instruments a channel can use, with the name a new channel gets. */
export const INSTRUMENTS: readonly DeviceSpec[] = INSTRUMENT_SPECS;

export const isInstrument = (v: unknown): v is Instrument => INSTRUMENT_SPECS.some((i) => i.id === v);

const db = (id: string, name: string, min: number, max: number, def: number): ParamSpec => ({
  id,
  name,
  unit: "dB",
  min,
  max,
  def,
  step: 0.1,
});

/**
 * Mixer effects (M1.5, 28 Nov 2026), each built from native Web Audio nodes. Defaults are
 * neutral where that makes sense (EQ flat), so adding an effect never jumps the sound.
 */
export const EFFECT_SPECS = [
  {
    // openDAW (andremichelle)'s band layout, reduced: low cut, low shelf, one bell, high shelf, high cut.
    id: "eq",
    name: "EQ",
    kind: "effect",
    params: [
      hz("lowcut", "Low cut", 20, 1000, 20),
      hz("lowf", "Low freq", 40, 500, 120),
      db("low", "Low", -18, 18, 0),
      hz("midf", "Mid freq", 200, 8000, 1000),
      db("mid", "Mid", -18, 18, 0),
      { id: "q", name: "Mid width", unit: "x", min: 0.3, max: 8, def: 1, step: 0.1, curve: "exp" },
      hz("highf", "High freq", 2000, 16000, 8000),
      db("high", "High", -18, 18, 0),
      hz("highcut", "High cut", 1000, 20000, 20000),
      // How steep both cuts are (effects cross-check change 8): 12, 24 or 48 dB per octave.
      { id: "slope", name: "Cut slope", unit: "", min: 0, max: 2, def: 0, step: 1, options: ["12 dB/oct", "24 dB/oct", "48 dB/oct"] },
    ],
  },
  {
    id: "comp",
    name: "Compressor",
    kind: "effect",
    params: [
      db("threshold", "Threshold", -60, 0, -18),
      { id: "ratio", name: "Ratio", unit: "x", min: 1, max: 20, def: 4, step: 0.1, curve: "exp" },
      ms("attack", "Attack", 1, 200, 10),
      ms("release", "Release", 10, 1000, 150),
      db("makeup", "Makeup", 0, 24, 0),
    ],
  },
  {
    id: "reverb",
    name: "Reverb",
    kind: "effect",
    params: [ms("decay", "Decay", 200, 10000, 2000), ms("predelay", "Pre-delay", 0, 200, 10), hz("damp", "Damping", 1000, 16000, 6000), pct("mix", "Mix", 30)],
  },
  {
    // Tempo-synced, as most producers set delays (3/16 is the dotted eighth).
    id: "delay",
    name: "Delay",
    kind: "effect",
    params: [
      // Stored as the option's index, so new values go at the end (triplets and a whole bar, 30 Nov 2026).
      { id: "time", name: "Time", unit: "", min: 0, max: 8, def: 3, step: 1, options: ["1/16", "1/8", "3/16", "1/4", "3/8", "1/2", "1/8 triplet", "1/4 triplet", "1/1"] },
      // Up to 100 %: a soft limiter inside the echo loop keeps it from running away.
      pct("feedback", "Feedback", 35, 0, 100),
      hz("damp", "Damping", 500, 16000, 6000),
      pct("mix", "Mix", 30),
      // Echoes alternate left and right.
      { id: "pingpong", name: "Ping-pong", unit: "", min: 0, max: 1, def: 0, step: 1, options: ["Off", "On"] },
      // Thins each repeat from below (FL's Fruity Delay low cut in the feedback).
      hz("lowcut", "Echo low cut", 20, 2000, 20),
    ],
  },
  {
    id: "sat",
    name: "Saturation",
    kind: "effect",
    params: [
      pct("drive", "Drive", 30),
      db("output", "Output", -12, 12, 0),
      pct("mix", "Mix", 100),
      // Tube: rounded and even; Tape: softer, rounding sooner; Hard: flat at the top, brightest.
      { id: "shape", name: "Shape", unit: "", min: 0, max: 2, def: 0, step: 1, options: ["Tube", "Tape", "Hard"] },
    ],
  },
  {
    // FL's Fruity Soft Clipper (threshold, post gain) with a softness control: nothing gets past
    // the ceiling; below it the sound is untouched, and Softness rounds the corner where it starts.
    id: "clip",
    name: "Clipper",
    kind: "effect",
    params: [db("gain", "Input", 0, 24, 0), db("ceiling", "Ceiling", -24, 0, 0), pct("soft", "Softness", 50), db("output", "Output", -12, 12, 0)],
  },
] as const satisfies readonly DeviceSpec[];

export type Effect = (typeof EFFECT_SPECS)[number]["id"];
export const isEffect = (v: unknown): v is Effect => EFFECT_SPECS.some((e) => e.id === v);
/** Delay times in beats, in the order of the delay's Time options. */
export const DELAY_BEATS = [0.25, 0.5, 0.75, 1, 1.5, 2, 1 / 3, 2 / 3, 4] as const;

/** Every device: instruments and mixer effects. */
export const DEVICES: readonly DeviceSpec[] = [...INSTRUMENT_SPECS, ...EFFECT_SPECS];

export const deviceSpec = (id: string): DeviceSpec | undefined => DEVICES.find((d) => d.id === id);

export const paramSpec = (device: string, param: string): ParamSpec | undefined =>
  deviceSpec(device)?.params.find((p) => p.id === param);

/** A parameter's value for use: rounded to its step and clamped; the default when unusable. */
export function readParam(spec: ParamSpec, v: unknown): number {
  if (typeof v !== "number" || !Number.isFinite(v)) return spec.def;
  const stepped = Math.round(v / spec.step) * spec.step;
  // 7 × 0.1 is 0.7000000000000001 in floating point: round to the step's decimals, as the
  // server repair does, or the server would "fix" values the browser wrote.
  const decimals = spec.step < 1 ? Math.ceil(-Math.log10(spec.step)) : 0;
  return Math.min(spec.max, Math.max(spec.min, Number(stepped.toFixed(decimals))));
}

/** Knob position (0–1) to value and back, following the parameter's curve. */
export function paramFromUnit(spec: ParamSpec, u: number): number {
  const x = Math.min(1, Math.max(0, u));
  const raw =
    spec.curve === "exp" && spec.min > 0
      ? spec.min * (spec.max / spec.min) ** x
      : spec.curve === "exp"
        ? spec.min + (spec.max - spec.min) * x * x
        : spec.min + (spec.max - spec.min) * x;
  return readParam(spec, raw);
}

export function paramToUnit(spec: ParamSpec, v: number): number {
  if (spec.max === spec.min) return 0;
  if (spec.curve === "exp" && spec.min > 0) return Math.log(v / spec.min) / Math.log(spec.max / spec.min);
  if (spec.curve === "exp") return Math.sqrt((v - spec.min) / (spec.max - spec.min));
  return (v - spec.min) / (spec.max - spec.min);
}

/** A value as shown next to a knob: "420 ms", "1.5 kHz", "50 %". */
export function formatParam(spec: ParamSpec, v: number): string {
  if (spec.options) return spec.options[v] ?? "";
  if (spec.unit === "Hz" && v >= 1000) return `${(v / 1000).toFixed(v >= 10000 ? 1 : 2)} kHz`;
  if (spec.unit === "ms" && v >= 1000) return `${(v / 1000).toFixed(2)} s`;
  const digits = spec.step < 1 ? Math.max(0, Math.ceil(-Math.log10(spec.step))) : 0;
  return `${v.toFixed(digits)}${spec.unit ? ` ${spec.unit}` : ""}`;
}
