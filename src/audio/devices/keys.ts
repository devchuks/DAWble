/** Keys: three detuned partials through a closing low-pass filter. */
import { handle, makeAmp, transpose, velocityGain, type InstrumentDevice } from "./voice";

/** Natural pitch at the root note: middle C. */
const NATURAL_HZ = 261.63;
const PARTIALS: readonly [OscillatorType, number, number, number][] = [
  ["sine", 1, 0, 0.55],
  ["triangle", 1, 5, 0.35],
  ["sine", 2, -3, 0.18],
];

export const keys: InstrumentDevice = {
  id: "keys",
  play({ ctx, out, note, when, dur, tune, param }) {
    const level = velocityGain(note.vel);
    const amp = makeAmp(ctx, out, when);
    const f = NATURAL_HZ * transpose(note.pitch, tune);
    const bright = param("bright");
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(bright, when);
    // Closes to 38 % of the brightness (4200 → 1600 Hz at the default).
    filter.frequency.exponentialRampToValueAtTime(Math.max(100, bright * (1600 / 4200)), when + 0.35);
    filter.connect(amp);
    const release = param("release") / 1000;
    const hold = Math.max(0.05, dur);
    // The release is a time constant; 6.7 of them is silent (the default 90 ms gives 0.6 s).
    const end = when + hold + Math.max(0.6, release * 6.7);
    const sources: OscillatorNode[] = [];
    const gains: GainNode[] = [];
    for (const [type, ratio, cents, gain] of PARTIALS) {
      const osc = ctx.createOscillator();
      osc.type = type;
      osc.frequency.value = f * ratio;
      osc.detune.value = cents;
      const g = ctx.createGain();
      g.gain.value = gain;
      osc.connect(g).connect(filter);
      osc.start(when);
      osc.stop(end);
      sources.push(osc);
      gains.push(g);
    }
    amp.gain.linearRampToValueAtTime(level * 0.5, when + 0.004);
    amp.gain.setTargetAtTime(level * 0.28, when + 0.004, 0.12);
    amp.gain.setTargetAtTime(0, when + hold, release);
    return handle(when, { sources, nodes: [filter, ...gains], amp, end });
  },
};
