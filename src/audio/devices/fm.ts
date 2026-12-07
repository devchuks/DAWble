/**
 * FM: a two-operator FM synth (a sine modulating a sine), for electric pianos, bells and mallets.
 * The modulation fades with its own decay, so notes start bright and mellow out, as a DX7's EP.
 */
import { handle, makeAmp, transpose, velocityGain, type InstrumentDevice } from "./voice";

/** Natural pitch at the root note: middle C. */
const NATURAL_HZ = 261.63;

export const fm: InstrumentDevice = {
  id: "fm",
  play({ ctx, out, note, when, dur, tune, param }) {
    const level = velocityGain(note.vel);
    const amp = makeAmp(ctx, out, when);
    const f = NATURAL_HZ * transpose(note.pitch, tune);
    const ratio = param("ratio");
    // FM amount 100 % is a modulation index of 8; harder notes are brighter, as on an EP.
    const index = (param("amount") / 100) * 8 * (0.5 + 0.5 * (note.vel / 127));
    const depth = index * f * ratio;
    const attack = param("attack") / 1000;
    const decay = param("decay") / 1000;
    const sustain = param("sustain") / 100;
    const release = param("release") / 1000;
    const hold = Math.max(0.03, dur);
    const end = when + hold + Math.max(0.05, release * 5);

    const carrier = ctx.createOscillator();
    carrier.frequency.value = f;
    const mod = ctx.createOscillator();
    mod.frequency.value = f * ratio;
    const modGain = ctx.createGain();
    modGain.gain.setValueAtTime(depth, when);
    modGain.gain.setTargetAtTime(depth * 0.12, when, Math.max(0.005, param("fmdecay") / 1000 / 3));
    mod.connect(modGain).connect(carrier.frequency);
    carrier.connect(amp);

    const peak = level * 0.6;
    amp.gain.linearRampToValueAtTime(peak, when + Math.max(0.002, attack));
    amp.gain.setTargetAtTime(peak * sustain, when + Math.max(0.002, attack), Math.max(0.005, decay / 3));
    amp.gain.setTargetAtTime(0, when + hold, Math.max(0.005, release));
    for (const o of [mod, carrier]) {
      o.start(when);
      o.stop(end);
    }
    return handle(when, { sources: [mod, carrier], nodes: [modGain], amp, end });
  },
};
