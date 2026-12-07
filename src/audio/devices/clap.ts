/** Clap: band-passed noise in three quick bursts, then a tail. */
import {
  clampHz,
  handle,
  makeAmp,
  noiseOffsetOf,
  noiseSource,
  timeScaleOf,
  transpose,
  velocityGain,
  type InstrumentDevice,
} from "./voice";

export const clap: InstrumentDevice = {
  id: "clap",
  play({ ctx, out, note, when, tune, param, noise }) {
    const level = velocityGain(note.vel);
    const amp = makeAmp(ctx, out, when);
    const t = transpose(note.pitch, tune);
    const scale = timeScaleOf(t);
    const band = ctx.createBiquadFilter();
    band.type = "bandpass";
    band.frequency.value = clampHz(ctx, param("tone") * t);
    band.Q.value = 1.1;
    for (let i = 0; i < 3; i++) {
      const at = when + i * 0.011;
      amp.gain.setValueAtTime(level, at);
      amp.gain.exponentialRampToValueAtTime(level * 0.2, at + 0.009);
    }
    amp.gain.setValueAtTime(level * 0.8, when + 0.033);
    const decay = Math.max(0.04, (param("decay") / 1000) * scale);
    amp.gain.exponentialRampToValueAtTime(0.001, when + decay);
    const end = when + decay + 0.02 * scale;
    const src = noiseSource(ctx, noise, when, end - when, noiseOffsetOf(note), t);
    src.connect(band).connect(amp);
    return handle(when, { sources: [src], nodes: [band], amp, end });
  },
};
