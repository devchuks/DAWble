/** Kick: a sine that drops in pitch, plus a short noise click. */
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

export const kick: InstrumentDevice = {
  id: "kick",
  play({ ctx, out, note, when, tune, param, noise }) {
    const level = velocityGain(note.vel);
    const amp = makeAmp(ctx, out, when);
    const t = transpose(note.pitch, tune);
    const scale = timeScaleOf(t);
    const decay = (param("decay") / 1000) * scale;
    const pitch = param("pitch");
    const body = ctx.createOscillator();
    body.type = "sine";
    body.frequency.setValueAtTime(clampHz(ctx, pitch * t), when);
    body.frequency.exponentialRampToValueAtTime(clampHz(ctx, pitch * 0.3 * t), when + 0.11 * scale);
    amp.gain.linearRampToValueAtTime(level, when + 0.002);
    amp.gain.exponentialRampToValueAtTime(0.001, when + decay);
    body.connect(amp);
    const clickFilter = ctx.createBiquadFilter();
    clickFilter.type = "highpass";
    clickFilter.frequency.value = clampHz(ctx, 3000 * t);
    const clickGain = ctx.createGain();
    clickGain.gain.setValueAtTime(Math.max(0.001, level * (param("click") / 100)), when);
    clickGain.gain.exponentialRampToValueAtTime(0.001, when + 0.006);
    const click = noiseSource(ctx, noise, when, 0.01, noiseOffsetOf(note), t);
    click.connect(clickFilter).connect(clickGain).connect(amp);
    body.start(when);
    const end = when + decay + 0.03 * scale;
    body.stop(end);
    return handle(when, { sources: [click, body], nodes: [clickFilter, clickGain], amp, end });
  },
};
