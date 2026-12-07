/**
 * Pad: three detuned saws spread across the stereo field, with a sub an octave down, through a
 * low-pass filter, with a slow attack and a long release (pads and strings).
 */
import { clampHz, handle, makeAmp, transpose, velocityGain, type InstrumentDevice } from "./voice";

/** Natural pitch at the root note: middle C. */
const NATURAL_HZ = 261.63;

export const pad: InstrumentDevice = {
  id: "pad",
  play({ ctx, out, note, when, dur, tune, param }) {
    const level = velocityGain(note.vel);
    const amp = makeAmp(ctx, out, when);
    const f = NATURAL_HZ * transpose(note.pitch, tune);
    const attack = param("attack") / 1000;
    const release = param("release") / 1000;
    const spread = param("detune");
    const hold = Math.max(0.05, dur);
    const end = when + hold + Math.max(0.1, release * 5);
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.Q.value = 0.9;
    const cutoff = param("cutoff");
    // The filter opens a little as the note swells in.
    filter.frequency.setValueAtTime(clampHz(ctx, cutoff * 0.6), when);
    filter.frequency.linearRampToValueAtTime(clampHz(ctx, cutoff), when + Math.max(0.01, attack));
    filter.connect(amp);
    const sources: OscillatorNode[] = [];
    const nodes: AudioNode[] = [filter];
    const voices: [number, number, number, number][] = [
      // detune (×spread), pan, gain, octave
      [-1, -0.6, 0.3, 1],
      [0, 0, 0.3, 1],
      [1, 0.6, 0.3, 1],
      [0, 0, (param("sub") / 100) * 0.5, 0.5],
    ];
    for (const [d, pan, gain, octave] of voices) {
      if (gain <= 0) continue;
      const osc = ctx.createOscillator();
      osc.type = octave < 1 ? "triangle" : "sawtooth";
      osc.frequency.value = f * octave;
      osc.detune.value = d * spread;
      const g = ctx.createGain();
      g.gain.value = gain;
      const p = ctx.createStereoPanner();
      p.pan.value = pan * (param("width") / 100);
      osc.connect(g).connect(p).connect(filter);
      osc.start(when);
      osc.stop(end);
      sources.push(osc);
      nodes.push(g, p);
    }
    // A note shorter than the attack releases from wherever the swell had got to.
    const reach = Math.max(0.005, Math.min(attack, hold));
    const peak = level * 0.55 * (attack > 0 ? Math.min(1, reach / attack) : 1);
    amp.gain.linearRampToValueAtTime(peak, when + reach);
    amp.gain.setTargetAtTime(0, when + hold, Math.max(0.01, release));
    return handle(when, { sources, nodes, amp, end });
  },
};
