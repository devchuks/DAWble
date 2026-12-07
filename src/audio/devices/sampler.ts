/**
 * Sampler (FL Studio's Sampler channel): plays the channel's sample, tuned to its root note.
 * - Start and End trim it (percent of its length); Reverse plays it backwards.
 * - Gate: Off plays to the end whatever the note length (one-shot, for drums); On stops when the
 *   note ends; Loop repeats the trimmed part until the note ends.
 * - Attack, decay, sustain and release shape the level; Mono stops the previous note.
 * - With no sample, or one not downloaded yet, the note is silent (the channel shows
 *   "Missing sample").
 */
import { handle, makeAmp, transpose, velocityGain, type InstrumentDevice, type VoiceHandle } from "./voice";

const reversed = new WeakMap<AudioBuffer, AudioBuffer>();
/** The fade to silence at a sample's stop. */
const END_FADE_S = 0.005;

/** The buffer played backwards, made once per buffer. */
function reverse(ctx: BaseAudioContext, b: AudioBuffer): AudioBuffer {
  let r = reversed.get(b);
  if (!r) {
    r = ctx.createBuffer(b.numberOfChannels, b.length, b.sampleRate);
    // The browser's own copy and reverse: far quicker than a loop, so the first reversed note
    // doesn't stall the scheduler on a long sample (cross-check finding 11).
    for (let c = 0; c < b.numberOfChannels; c++) r.copyToChannel(b.getChannelData(c).slice().reverse(), c);
    reversed.set(b, r);
  }
  return r;
}

const silent = (when: number): VoiceHandle => ({ start: when, end: when, cancel() {}, fade() {} });

export const sampler: InstrumentDevice = {
  id: "sampler",
  play({ ctx, out, note, when, dur, tune, param, sample }) {
    if (!sample) return silent(when);
    const back = param("reverse") === 1;
    const buffer = back ? reverse(ctx, sample) : sample;
    const length = sample.duration;
    let from = (Math.min(param("start"), param("end")) / 100) * length;
    let to = (Math.max(param("start"), param("end")) / 100) * length;
    if (back) [from, to] = [length - to, length - from];
    if (to - from < 0.002) return silent(when);
    const rate = transpose(note.pitch, tune);
    const gate = param("gate");
    const region = (to - from) / rate; // seconds the trimmed part lasts at this pitch

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.value = rate;
    if (gate === 2) {
      src.loop = true;
      src.loopStart = from;
      src.loopEnd = to;
    }
    const level = velocityGain(note.vel);
    const amp = makeAmp(ctx, out, when);
    const attack = param("attack") / 1000;
    const decay = param("decay") / 1000;
    const sustain = param("sustain") / 100;
    const release = param("release") / 1000;
    // Decay from where the attack ramp really ends (its default attack is 0: cross-check finding 51).
    const peakAt = when + Math.max(0.002, attack);
    amp.gain.linearRampToValueAtTime(level, peakAt);
    if (sustain < 1) amp.gain.setTargetAtTime(level * sustain, peakAt, Math.max(0.001, decay / 3));
    // One-shot plays the whole trimmed part; On and Loop stop when the note ends.
    const hold = gate === 0 ? region : gate === 1 ? Math.min(region, Math.max(0.01, dur)) : Math.max(0.01, dur);
    const releaseAt = when + hold;
    amp.gain.setTargetAtTime(0, Math.max(peakAt, releaseAt - (gate === 0 ? 0.004 : 0)), Math.max(0.002, release / 4));
    const end = Math.min(when + (gate === 2 ? Infinity : region), releaseAt + release + 0.02);
    // Whatever the envelope has reached, the last 5 ms fade to silence by the stop: a trimmed
    // sample, Gate, or Reverse (ending on the original attack) used to end with a click (finding 52).
    const tail = ctx.createGain();
    tail.gain.setValueAtTime(1, Math.max(when, end - END_FADE_S));
    tail.gain.linearRampToValueAtTime(0, end);
    src.connect(tail).connect(amp);
    src.start(when, from);
    src.stop(end);

    return handle(when, { sources: [src], nodes: [tail], amp, end });
  },
};
