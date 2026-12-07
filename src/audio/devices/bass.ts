/**
 * 808: a saturated sine with a pitch drop at the start, held for the note's length. With Glide,
 * a note that starts while the previous one still sounds slides from its pitch instead.
 */
import { handle, makeAmp, saturationCurve, transpose, velocityGain, type InstrumentDevice } from "./voice";

/** Natural pitch at the root note: C2 concert pitch, so it is audible on laptop speakers. */
const NATURAL_HZ = 65.41;

export const bass: InstrumentDevice = {
  id: "bass",
  play({ ctx, out, note, when, dur, tune, param, previousPitch }) {
    const level = velocityGain(note.vel);
    const amp = makeAmp(ctx, out, when);
    const ratio = transpose(note.pitch, tune);
    const f = NATURAL_HZ * ratio;
    const osc = ctx.createOscillator();
    osc.type = "sine";
    const glide = param("glide") / 1000;
    if (previousPitch !== undefined && glide > 0) {
      osc.frequency.setValueAtTime(NATURAL_HZ * previousPitch, when);
      osc.frequency.exponentialRampToValueAtTime(f, when + glide);
    } else {
      osc.frequency.setValueAtTime(f * 2.2, when);
      osc.frequency.exponentialRampToValueAtTime(f, when + 0.03);
    }
    const shaper = ctx.createWaveShaper();
    // Drive 50 % is the original curve (tanh 2.2).
    shaper.curve = saturationCurve(0.2 + param("drive") * 0.04);
    const hold = Math.max(0.08, dur);
    amp.gain.linearRampToValueAtTime(level, when + 0.003);
    amp.gain.setTargetAtTime(level * 0.65, when + 0.05, param("decay") / 1000);
    amp.gain.setTargetAtTime(0, when + hold, 0.03);
    const end = when + hold + 0.2;
    osc.connect(shaper).connect(amp);
    osc.start(when);
    osc.stop(end);
    return handle(when, { sources: [osc], nodes: [shaper], amp, end, glide: { ratio, end: when + hold } });
  },
};
