/**
 * Built-in presets for the instruments (FL's preset menu on every plugin), picked in Channel
 * settings. Picking one sets every parameter of the instrument at once: the preset's values, the
 * defaults for the rest. One edit.
 */
import { presetValues, type EffectPreset } from "./effectPresets";

export type InstrumentPreset = EffectPreset;

// Synth: Osc 1/2 waves are 0 Saw, 1 Square, 2 Triangle, 3 Sine.
export const INSTRUMENT_PRESETS: Readonly<Record<string, readonly InstrumentPreset[]>> = {
  synth: [
    { name: "Init", values: {} },
    // Pads
    { name: "Warm pad", values: { wave1: 0, wave2: 0, fine2: 9, unison: 3, spread: 18, cutoff: 1400, res: 0.9, envamt: 15, fdecay: 1500, attack: 600, decay: 2000, sustain: 85, release: 1500, lforate: 0.3, lfoamt: 12 } },
    { name: "Glass pad", values: { wave1: 2, wave2: 3, semi2: 12, fine2: 4, mix: 40, unison: 3, spread: 10, cutoff: 5000, attack: 400, decay: 1800, sustain: 70, release: 1800, lforate: 0.2, lfoamt: 8 } },
    // Plucks
    { name: "Saw pluck", values: { wave1: 0, wave2: 0, fine2: 8, unison: 2, spread: 12, cutoff: 600, res: 2, envamt: 80, fdecay: 180, attack: 1, decay: 260, sustain: 0, release: 180 } },
    { name: "Square pluck", values: { wave1: 1, wave2: 2, semi2: 12, fine2: 0, cutoff: 900, res: 3, envamt: 70, fdecay: 140, attack: 1, decay: 200, sustain: 0, release: 120 } },
    // Leads
    { name: "Saw lead", values: { wave1: 0, wave2: 0, fine2: 12, unison: 3, spread: 14, cutoff: 4200, res: 1.5, envamt: 20, fdecay: 300, attack: 4, decay: 400, sustain: 85, release: 160, glide: 40 } },
    { name: "Square lead", values: { wave1: 1, wave2: 1, semi2: -12, fine2: 5, mix: 35, cutoff: 3000, res: 2, envamt: 25, attack: 3, sustain: 90, release: 120, lforate: 5.5, lfoamt: 6 } },
    // Bells
    { name: "Bell", values: { wave1: 3, wave2: 2, semi2: 19, fine2: 0, mix: 35, cutoff: 9000, attack: 1, decay: 1600, sustain: 0, release: 1400 } },
    // Brass
    { name: "Brass", values: { wave1: 0, wave2: 0, fine2: 6, unison: 2, spread: 8, cutoff: 900, res: 1.2, envamt: 60, fdecay: 350, attack: 45, decay: 600, sustain: 80, release: 220 } },
    // Strings
    { name: "Strings", values: { wave1: 0, wave2: 0, fine2: 11, unison: 5, spread: 22, cutoff: 2600, res: 0.7, envamt: 10, fdecay: 900, attack: 350, decay: 1200, sustain: 90, release: 900, lforate: 5, lfoamt: 4 } },
    { name: "Sub bass", values: { wave1: 3, wave2: 2, semi2: 0, fine2: 0, mix: 30, cutoff: 600, attack: 2, decay: 400, sustain: 90, release: 80, glide: 60 } },
    { name: "Reese bass", values: { wave1: 0, wave2: 0, fine2: 25, unison: 2, spread: 20, cutoff: 700, res: 1.5, attack: 4, decay: 500, sustain: 90, release: 120 } },
  ],
  fm: [
    { name: "Electric piano", values: {} },
    { name: "Bright EP", values: { amount: 55, fmdecay: 900, decay: 1800, sustain: 25 } },
    { name: "Bell", values: { ratio: 3.5, amount: 45, fmdecay: 2500, attack: 1, decay: 3000, sustain: 0, release: 2500 } },
    { name: "Glass", values: { ratio: 5, amount: 25, fmdecay: 1200, decay: 2000, sustain: 10, release: 1500 } },
    { name: "Mallet", values: { ratio: 4, amount: 40, fmdecay: 120, attack: 1, decay: 450, sustain: 0, release: 300 } },
    { name: "Marimba", values: { ratio: 10, amount: 20, fmdecay: 60, attack: 1, decay: 350, sustain: 0, release: 250 } },
    { name: "FM bass", values: { ratio: 1, amount: 60, fmdecay: 200, attack: 1, decay: 500, sustain: 60, release: 90 } },
  ],
  pluck: [
    { name: "Guitar", values: {} },
    { name: "Harp", values: { tone: 45, decay: 3500, release: 1500 } },
    { name: "Koto", values: { tone: 85, decay: 1800, release: 400 } },
    { name: "Muted", values: { tone: 20, decay: 350, release: 80 } },
    { name: "Bright", values: { tone: 95, decay: 2500, release: 600 } },
  ],
  pad: [
    { name: "Warm", values: {} },
    { name: "Strings", values: { cutoff: 3600, detune: 18, attack: 300, release: 900, sub: 0, width: 80 } },
    { name: "Dark", values: { cutoff: 700, detune: 10, attack: 900, release: 2500, sub: 40 } },
    { name: "Wide", values: { cutoff: 2600, detune: 28, attack: 500, release: 2000, width: 100 } },
    { name: "Swell", values: { cutoff: 1800, attack: 2500, release: 3000 } },
  ],
  organ: [
    { name: "Full", values: {} },
    { name: "Jazz", values: { sub: 80, main: 80, octave: 0, upper: 0, perc: 60, click: 40, vibrato: 30 } },
    { name: "Gospel", values: { sub: 90, main: 90, octave: 70, upper: 60, perc: 0, click: 30, vibrato: 60 } },
    { name: "Soft", values: { sub: 0, main: 80, octave: 30, upper: 0, perc: 0, click: 0, vibrato: 20 } },
  ],
};

/** The instrument's settings for a preset (defaults for what it leaves out). */
export const instrumentPresetValues = (device: string, preset: InstrumentPreset) => presetValues(device, preset);

/** The preset the instrument's settings match exactly, if any (for the menu's shown value). */
export function matchingInstrumentPreset(device: string, params: (id: string) => number): InstrumentPreset | null {
  for (const preset of INSTRUMENT_PRESETS[device] ?? []) {
    const values = presetValues(device, preset);
    if (Object.entries(values).every(([id, v]) => Math.abs(params(id) - v) < 1e-6)) return preset;
  }
  return null;
}
