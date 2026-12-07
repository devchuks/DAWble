/** Hat: high-passed noise with a short decay. */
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

export const hat: InstrumentDevice = {
  id: "hat",
  play({ ctx, out, note, when, tune, param, noise }) {
    const level = velocityGain(note.vel);
    const amp = makeAmp(ctx, out, when);
    const t = transpose(note.pitch, tune);
    const scale = timeScaleOf(t);
    const high = ctx.createBiquadFilter();
    high.type = "highpass";
    high.frequency.value = clampHz(ctx, param("tone") * t);
    const decay = (param("decay") / 1000) * scale;
    amp.gain.linearRampToValueAtTime(level * 0.7, when + 0.001);
    amp.gain.exponentialRampToValueAtTime(0.001, when + decay);
    const end = when + decay + 0.015 * scale;
    const src = noiseSource(ctx, noise, when, end - when, noiseOffsetOf(note), t);
    src.connect(high).connect(amp);
    return handle(when, { sources: [src], nodes: [high], amp, end });
  },
};
