/**
 * Organ: a drawbar organ. Sine partials at the 16', 8', 4' and upper footages, a percussive second
 * harmonic at the start, a key click, and vibrato. Full level while held, a short release.
 */
import { handle, makeAmp, transpose, velocityGain, type InstrumentDevice } from "./voice";

/** Natural pitch at the root note: middle C. */
const NATURAL_HZ = 261.63;

export const organ: InstrumentDevice = {
  id: "organ",
  play({ ctx, out, note, when, dur, tune, param, noise }) {
    const level = velocityGain(Math.max(90, note.vel)); // an organ barely follows velocity
    const amp = makeAmp(ctx, out, when);
    const f = NATURAL_HZ * transpose(note.pitch, tune);
    const hold = Math.max(0.03, dur);
    const release = 0.04;
    const end = when + hold + 0.3;
    const mix = ctx.createGain();
    mix.connect(amp);
    const sources: AudioScheduledSourceNode[] = [];
    const nodes: AudioNode[] = [mix];
    // Footage: ratio to the 8' and its drawbar (0–1). The upper drawbar sounds 2⅔' and 2'.
    const bars: [number, number][] = [
      [0.5, param("sub") / 100],
      [1, param("main") / 100],
      [2, param("octave") / 100],
      [3, param("upper") / 100],
      [4, (param("upper") / 100) * 0.8],
    ];
    const total = Math.max(1, bars.reduce((s, [, g]) => s + g, 0));
    // Vibrato: one slow wobble on every partial's pitch.
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 6.2;
    const lfoDepth = ctx.createGain();
    lfoDepth.gain.value = (param("vibrato") / 100) * 25;
    lfo.connect(lfoDepth);
    lfo.start(when);
    lfo.stop(end);
    // A source too: with every drawbar at 0 the voice still ends (and is let go) at `end`.
    sources.push(lfo);
    nodes.push(lfoDepth);
    for (const [ratio, gain] of bars) {
      if (gain <= 0 || f * ratio > ctx.sampleRate / 2 - 200) continue;
      const osc = ctx.createOscillator();
      osc.frequency.value = f * ratio;
      lfoDepth.connect(osc.detune);
      const g = ctx.createGain();
      g.gain.value = gain / total;
      osc.connect(g).connect(mix);
      osc.start(when);
      osc.stop(end);
      sources.push(osc);
      nodes.push(g);
    }
    // Percussion: the 4' partial, loud at first and gone within a quarter second.
    const perc = param("perc") / 100;
    if (perc > 0) {
      const osc = ctx.createOscillator();
      osc.frequency.value = f * 2;
      const g = ctx.createGain();
      g.gain.setValueAtTime(perc * 0.6, when);
      g.gain.setTargetAtTime(0, when + 0.005, 0.07);
      osc.connect(g).connect(mix);
      osc.start(when);
      osc.stop(Math.min(end, when + 0.6));
      sources.unshift(osc);
      nodes.push(g);
    }
    // Key click: a few milliseconds of noise.
    const click = param("click") / 100;
    if (click > 0) {
      const src = ctx.createBufferSource();
      src.buffer = noise;
      const g = ctx.createGain();
      g.gain.setValueAtTime(click * 0.25, when);
      g.gain.setTargetAtTime(0, when, 0.003);
      src.connect(g).connect(mix);
      src.start(when, (note.tick % 997) / 997);
      src.stop(when + 0.03);
      sources.unshift(src);
      nodes.push(g);
    }
    amp.gain.linearRampToValueAtTime(level * 0.5, when + 0.004);
    amp.gain.setValueAtTime(level * 0.5, when + hold);
    amp.gain.setTargetAtTime(0, when + hold, release);
    return handle(when, { sources, nodes, amp, end });
  },
};
