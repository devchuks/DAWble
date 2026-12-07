/**
 * Built-in presets for each mixer effect (FL's preset menu on every plugin). Picking one sets every
 * parameter of the effect at once: the preset's values, the defaults for the rest. One edit.
 */
import { paramSpec, deviceSpec } from "./devices";

export interface EffectPreset {
  readonly name: string;
  readonly values: Readonly<Record<string, number>>;
}

export const EFFECT_PRESETS: Readonly<Record<string, readonly EffectPreset[]>> = {
  eq: [
    { name: "Flat", values: {} },
    { name: "Low cut 100 Hz", values: { lowcut: 100 } },
    { name: "Bass boost", values: { lowf: 90, low: 5 } },
    { name: "Less mud", values: { midf: 300, mid: -4, q: 1.2 } },
    { name: "Presence", values: { midf: 3500, mid: 3, q: 1 } },
    { name: "Air", values: { highf: 10000, high: 4 } },
    { name: "Telephone", values: { lowcut: 400, highcut: 3500, midf: 1500, mid: 4 } },
    { name: "Steep low cut 150 Hz", values: { lowcut: 150, slope: 2 } },
  ],
  comp: [
    { name: "Gentle", values: { threshold: -18, ratio: 2, attack: 20, release: 200, makeup: 2 } },
    { name: "Vocal", values: { threshold: -22, ratio: 3.5, attack: 8, release: 120, makeup: 4 } },
    { name: "Drum bus", values: { threshold: -16, ratio: 4, attack: 25, release: 100, makeup: 3 } },
    { name: "Punchy kick", values: { threshold: -20, ratio: 5, attack: 30, release: 80, makeup: 3 } },
    { name: "Squash", values: { threshold: -36, ratio: 12, attack: 2, release: 60, makeup: 10 } },
  ],
  reverb: [
    { name: "Small room", values: { decay: 600, predelay: 5, damp: 7000, mix: 20 } },
    { name: "Plate", values: { decay: 1600, predelay: 10, damp: 9000, mix: 25 } },
    { name: "Hall", values: { decay: 3200, predelay: 25, damp: 6000, mix: 30 } },
    { name: "Dark hall", values: { decay: 4000, predelay: 30, damp: 2500, mix: 30 } },
    { name: "Long tail", values: { decay: 8000, predelay: 40, damp: 5000, mix: 35 } },
  ],
  delay: [
    { name: "Slapback", values: { time: 0, feedback: 0, mix: 25 } },
    { name: "1/8 echo", values: { time: 1, feedback: 35, mix: 25 } },
    { name: "Dotted 1/8", values: { time: 2, feedback: 40, mix: 30 } },
    { name: "1/4 echo", values: { time: 3, feedback: 45, mix: 25 } },
    { name: "Dark repeats", values: { time: 2, feedback: 60, damp: 1500, mix: 30 } },
    { name: "Ping-pong 1/8", values: { time: 1, feedback: 45, mix: 30, pingpong: 1 } },
    { name: "Triplet echo", values: { time: 7, feedback: 40, mix: 25, lowcut: 300 } },
    { name: "Dub throw", values: { time: 2, feedback: 85, damp: 2500, lowcut: 250, mix: 35, pingpong: 1 } },
  ],
  sat: [
    { name: "Warm", values: { drive: 20, output: 0, mix: 100 } },
    { name: "Tape", values: { drive: 40, output: -1, mix: 70 } },
    { name: "Crunch", values: { drive: 70, output: -3, mix: 100 } },
    { name: "Parallel grit", values: { drive: 90, output: -4, mix: 35 } },
    { name: "Tape warmth", values: { drive: 35, output: -1, mix: 100, shape: 1 } },
    { name: "Hard drive", values: { drive: 60, output: -6, mix: 100, shape: 2 } },
  ],
  clip: [
    { name: "Soft ceiling", values: { gain: 0, ceiling: -1, soft: 60, output: 0 } },
    { name: "Loud and soft", values: { gain: 6, ceiling: -1, soft: 80, output: 0 } },
    { name: "Hard clip", values: { gain: 6, ceiling: -3, soft: 0, output: 0 } },
    { name: "Drums forward", values: { gain: 4, ceiling: -2, soft: 30, output: 0 } },
  ],
};

/** Every parameter of the effect: the preset's values, the defaults for the rest (clamped). */
export function presetValues(device: string, preset: EffectPreset): Record<string, number> {
  const spec = deviceSpec(device);
  const out: Record<string, number> = {};
  for (const p of spec?.params ?? []) out[p.id] = preset.values[p.id] ?? p.def;
  for (const id of Object.keys(preset.values)) if (!paramSpec(device, id)) throw new Error(`${device} preset ${preset.name}: no parameter ${id}`);
  return out;
}

/** The preset the effect's settings match exactly, if any (for the menu's shown value). */
export function matchingPreset(device: string, params: (id: string) => number): EffectPreset | null {
  for (const preset of EFFECT_PRESETS[device] ?? []) {
    const values = presetValues(device, preset);
    if (Object.entries(values).every(([id, v]) => Math.abs(params(id) - v) < 1e-6)) return preset;
  }
  return null;
}
