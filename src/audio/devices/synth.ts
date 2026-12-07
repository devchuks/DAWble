/**
 * Synth: two oscillators (each with unison voices spread in pitch) mixed into a low-pass filter
 * with its own envelope and an LFO, then an amp envelope. Glide slides from the previous note
 * while it still sounds. Tuned like every instrument: the root note plays middle C's pitch.
 */
import { clampHz, handle, makeAmp, transpose, velocityGain, type InstrumentDevice } from "./voice";

const NATURAL_HZ = 261.63;
const WAVES: readonly OscillatorType[] = ["sawtooth", "square", "triangle", "sine"];

export const synth: InstrumentDevice = {
  id: "synth",
  play({ ctx, out, note, when, dur, tune, param, previousPitch }) {
    const ratio = transpose(note.pitch, tune);
    const f = NATURAL_HZ * ratio;
    const glide = param("glide") / 1000;
    const from = previousPitch !== undefined && glide > 0 ? NATURAL_HZ * previousPitch : null;
    const level = velocityGain(note.vel);
    const attack = param("attack") / 1000;
    const decay = param("decay") / 1000;
    const sustain = param("sustain") / 100;
    const release = param("release") / 1000;
    const hold = Math.max(0.02, dur);
    // The release is a time constant of release / 3, so -60 dB comes 6.9 of those after it starts:
    // 2.3 × release. Voices used to live 5 × release, more than twice as long as heard (finding 15).
    const end = when + hold + Math.max(0.05, release * 2.4) + 0.02;

    // Amp envelope (ADSR), then out.
    // The decay starts where the attack ramp really ends: starting it at `when + attack` while the
    // ramp ran to `when + 2 ms` let the ramp win, holding full level (cross-check finding 51).
    const peakAt = when + Math.max(0.002, attack);
    const amp = makeAmp(ctx, out, when);
    amp.gain.linearRampToValueAtTime(level, peakAt);
    amp.gain.setTargetAtTime(level * sustain, peakAt, Math.max(0.001, decay / 3));
    amp.gain.setTargetAtTime(0, Math.max(when + hold, peakAt), Math.max(0.001, release / 3));

    // Filter with its own decay envelope (amount in octaves: ±100 % is ±4 octaves) and an LFO.
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.Q.value = param("res");
    const cutoff = param("cutoff");
    const peak = clampHz(ctx, cutoff * 2 ** ((param("envamt") / 100) * 4));
    filter.frequency.setValueAtTime(clampHz(ctx, peak), when);
    filter.frequency.setTargetAtTime(clampHz(ctx, cutoff), when + attack, Math.max(0.001, param("fdecay") / 3000));
    filter.connect(amp);
    const nodes: AudioNode[] = [filter];
    const sources: OscillatorNode[] = [];
    const lfoAmt = param("lfoamt") / 100;
    if (lfoAmt > 0) {
      const lfo = ctx.createOscillator();
      lfo.frequency.value = param("lforate");
      const depth = ctx.createGain();
      depth.gain.value = cutoff * lfoAmt * 0.9;
      lfo.connect(depth).connect(filter.frequency);
      lfo.start(when);
      lfo.stop(end);
      sources.push(lfo);
      nodes.push(depth);
    }

    // Oscillators: each one as `unison` voices spread evenly across ± half the detune.
    const unison = Math.round(param("unison"));
    const spread = param("spread");
    const mix2 = param("mix") / 100;
    const oscs: [number, number, number][] = [
      [param("wave1"), 0, 1 - mix2],
      [param("wave2"), param("semi2") * 100 + param("fine2"), mix2],
    ];
    for (const [wave, cents, gain] of oscs) {
      if (gain <= 0) continue;
      const g = ctx.createGain();
      g.gain.value = gain / Math.sqrt(unison);
      g.connect(filter);
      nodes.push(g);
      for (let u = 0; u < unison; u++) {
        const osc = ctx.createOscillator();
        osc.type = WAVES[wave] ?? "sawtooth";
        const offset = unison > 1 ? (u / (unison - 1) - 0.5) * spread : 0;
        osc.detune.value = cents + offset;
        if (from !== null) {
          osc.frequency.setValueAtTime(from, when);
          osc.frequency.exponentialRampToValueAtTime(f, when + glide);
        } else osc.frequency.setValueAtTime(f, when);
        osc.connect(g);
        osc.start(when);
        osc.stop(end);
        sources.push(osc);
      }
    }
    return handle(when, { sources, nodes, amp, end, glide: { ratio, end: when + hold } });
  },
};
