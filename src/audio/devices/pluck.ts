/**
 * Pluck: a Karplus-Strong string. A burst of noise runs round a delay one period long, a little
 * darker each time, so it rings at the note's pitch and fades like a plucked string. The string is
 * worked out in JavaScript once per pitch and setting (a delay in a Web Audio feedback loop can't
 * be shorter than 128 samples, too long for high notes) and played back as a buffer.
 */
import { handle, makeAmp, transpose, velocityGain, type InstrumentDevice } from "./voice";

/** Natural pitch at the root note: middle C. */
const NATURAL_HZ = 261.63;
/** Rendered strings kept for reuse (pitch, tone, decay and sample rate). */
const CACHE_SIZE = 96;
const cache = new Map<string, AudioBuffer>();

function string(ctx: BaseAudioContext, period: number, damping: number, decay: number): AudioBuffer {
  const rate = ctx.sampleRate;
  const key = `${rate}|${period}|${damping.toFixed(3)}|${decay.toFixed(2)}`;
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const length = Math.max(period * 2, Math.round(Math.min(8, decay + 0.05) * rate));
  const buffer = ctx.createBuffer(1, length, rate);
  const y = buffer.getChannelData(0);
  // Each trip round the loop loses enough that the string is 60 dB down after `decay` seconds.
  const loss = 10 ** ((-3 * period) / (decay * rate));
  let seed = 0x5eed + period;
  for (let n = 0; n < length; n++) {
    if (n < period) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      y[n] = seed / 0x3fffffff - 1;
    } else {
      const a = y[n - period]!;
      const b = y[n - period - 1] ?? a;
      y[n] = loss * ((1 - damping) * a + damping * b);
    }
  }
  cache.set(key, buffer);
  if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
  return buffer;
}

export const pluck: InstrumentDevice = {
  id: "pluck",
  play({ ctx, out, note, when, dur, tune, param }) {
    const level = velocityGain(note.vel);
    const amp = makeAmp(ctx, out, when);
    const f = Math.min(ctx.sampleRate / 4, NATURAL_HZ * transpose(note.pitch, tune));
    // A whole number of samples per trip, played a little faster to land exactly on the pitch.
    const period = Math.max(2, Math.ceil(ctx.sampleRate / f));
    // Tone 100 %: barely damped (bright, metallic); 0 %: the classic average of two samples (dull).
    const damping = 0.5 - (param("tone") / 100) * 0.46;
    const decay = param("decay") / 1000;
    const buffer = string(ctx, period, damping, decay);
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.value = (f * period) / ctx.sampleRate;
    const release = param("release") / 1000;
    const hold = Math.max(0.02, dur);
    const ring = buffer.duration / src.playbackRate.value;
    const end = when + Math.min(ring, hold + Math.max(0.03, release * 5));
    amp.gain.linearRampToValueAtTime(level * 0.8, when + 0.002);
    amp.gain.setTargetAtTime(0, when + hold, Math.max(0.005, release));
    src.connect(amp);
    src.start(when);
    src.stop(end);
    return handle(when, { sources: [src], nodes: [], amp, end });
  },
};
