/**
 * What automation clips can move (FL's "Create automation clip" on a knob), and how a 0–1 value
 * becomes the setting's own units. Targets are strings stored in the clip:
 * - `ch:{ch}:vol`, `ch:{ch}:pan`: a channel's volume (0–125 %) or pan (-100–100);
 * - `mix:{n}:vol`, `mix:{n}:pan`: a mixer track's;
 * - `fx:{n}:{slot}:{param}`: a parameter of the effect in that slot (whichever effect is there).
 * Only settings that move smoothly are offered (EFFECT_AUTOMATABLE).
 */
import { CHANNEL_LIMITS, FX_SLOTS, INSERTS, MIXER_LIMITS, type AutoPoint, type ChannelIndex } from "./schema";
import { paramFromUnit, paramSpec, paramToUnit, type ParamSpec } from "./devices";

/** Effect parameters an automation clip may move (the others change the sound in jumps). */
export const EFFECT_AUTOMATABLE: Readonly<Record<string, readonly string[]>> = {
  eq: ["lowcut", "lowf", "low", "midf", "mid", "q", "highf", "high", "highcut"],
  comp: ["threshold", "makeup"],
  reverb: ["mix"],
  delay: ["feedback", "mix"],
  sat: ["mix"],
};

export type AutoTarget =
  | { kind: "channel"; ch: ChannelIndex; field: "vol" | "pan" }
  | { kind: "mixer"; n: number; field: "vol" | "pan" }
  | { kind: "effect"; n: number; slot: number; param: string };

export const autoTarget = {
  channel: (ch: ChannelIndex, field: "vol" | "pan") => `ch:${ch}:${field}`,
  mixer: (n: number, field: "vol" | "pan") => `mix:${n}:${field}`,
  effect: (n: number, slot: number, param: string) => `fx:${n}:${slot}:${param}`,
};

const ALL_AUTOMATABLE = new Set(Object.values(EFFECT_AUTOMATABLE).flat());

export function parseAutoTarget(s: unknown): AutoTarget | null {
  if (typeof s !== "string" || s.length > 48) return null;
  let m = /^ch:(\d{1,10}):(vol|pan)$/.exec(s);
  if (m) {
    const ch = Number(m[1]);
    return ch <= 2 ** 31 - 1 ? { kind: "channel", ch, field: m[2] as "vol" | "pan" } : null;
  }
  m = /^mix:(\d{1,2}):(vol|pan)$/.exec(s);
  if (m) return Number(m[1]) <= INSERTS ? { kind: "mixer", n: Number(m[1]), field: m[2] as "vol" | "pan" } : null;
  m = /^fx:(\d{1,2}):(\d):([a-z0-9]{1,16})$/.exec(s);
  if (m && Number(m[1]) <= INSERTS && Number(m[2]) < FX_SLOTS && ALL_AUTOMATABLE.has(m[3]!))
    return { kind: "effect", n: Number(m[1]), slot: Number(m[2]), param: m[3]! };
  return null;
}

const LINEAR = (min: number, max: number, def: number): ParamSpec => ({ id: "", name: "", unit: "", min, max, def, step: 1 });
const VOL = LINEAR(CHANNEL_LIMITS.vol.min, CHANNEL_LIMITS.vol.max, CHANNEL_LIMITS.vol.def);
const PAN = LINEAR(CHANNEL_LIMITS.pan.min, CHANNEL_LIMITS.pan.max, CHANNEL_LIMITS.pan.def);
const FADER = LINEAR(MIXER_LIMITS.vol.min, MIXER_LIMITS.vol.max, MIXER_LIMITS.vol.def);

/** The range and curve a target's 0–1 value maps onto (for an effect: the device in the slot now). */
export function targetSpec(t: AutoTarget, effectDevice?: string | null): ParamSpec | null {
  if (t.kind === "channel") return t.field === "vol" ? VOL : PAN;
  if (t.kind === "mixer") return t.field === "vol" ? FADER : PAN;
  if (!effectDevice || !EFFECT_AUTOMATABLE[effectDevice]?.includes(t.param)) return null;
  return paramSpec(effectDevice, t.param) ?? null;
}

/** 0–1 to the setting's units (no rounding: automation moves smoothly). */
export function fromUnit(spec: ParamSpec, v: number): number {
  const x = Math.min(1, Math.max(0, v));
  if (spec.curve === "exp" && spec.min > 0) return spec.min * (spec.max / spec.min) ** x;
  return spec.min + (spec.max - spec.min) * x;
}
export const toUnit = (spec: ParamSpec, value: number) => paramToUnit(spec, value);
export { paramFromUnit };

/** The curve's value (0–1) at `t` ticks into the clip: straight lines between points. */
export function valueAt(points: readonly AutoPoint[], t: number): number {
  if (!points.length) return 0;
  if (t <= points[0]!.t) return points[0]!.v;
  for (let i = 1; i < points.length; i++) {
    const b = points[i]!;
    if (t === b.t) return b.v; // exactly on a point: its own value (no rounding error)
    if (t < b.t) {
      const a = points[i - 1]!;
      return a.v + ((b.v - a.v) * (t - a.t)) / (b.t - a.t);
    }
  }
  return points[points.length - 1]!.v;
}
