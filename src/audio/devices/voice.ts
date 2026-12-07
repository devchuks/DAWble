/**
 * What every instrument device shares: the voice handle (cancel before it starts, fade while it
 * sounds), tuning, velocity, and the noise source. Each voice has a gain envelope so it never
 * clicks.
 */
import { ROOT_PITCH, type Note } from "../../../shared/schema";

export interface VoiceHandle {
  readonly start: number;
  readonly end: number;
  /** Stops a voice that hasn't started yet; it never sounds. */
  cancel(): void;
  /** Fades a sounding voice out over ~20 ms (a hard stop would click). */
  fade(at: number): void;
  /** Schedules a short cut. Calling the returned function before it starts removes it. */
  cut?(at: number): () => void;
  /** The held pitch this voice can glide from at the given time. */
  glideFrom?(at: number): number | undefined;
  /** The note's pitch in cents (key × 100 + fine pitch), for slide notes. */
  readonly cents?: number;
  /**
   * Bends the voice to `cents` from its own pitch, arriving `dur` seconds after `at` (a slide
   * note). Returns a function that takes the bend back (the slide was cancelled).
   */
  bend?(cents: number, at: number, dur: number): () => void;
}

/** A channel's tuning: the key that plays the natural pitch (FL's root note) and fine tune in cents. */
export interface Tuning {
  readonly root: number;
  readonly fine: number;
}
export const DEFAULT_TUNING: Tuning = { root: ROOT_PITCH, fine: 0 };

/** Everything a device needs to start one note. */
export interface VoiceArgs {
  readonly ctx: BaseAudioContext;
  readonly out: AudioNode;
  readonly note: Note;
  readonly when: number;
  /** Note length in seconds (drums ignore it). */
  readonly dur: number;
  readonly tune: Tuning;
  /** This device's parameter values (defaults filled in). */
  readonly param: (id: string) => number;
  readonly noise: AudioBuffer;
  readonly previousPitch: number | undefined;
  /** The channel's sample, decoded, when it has one and it is loaded (the sampler). */
  readonly sample: AudioBuffer | null;
}

export interface InstrumentDevice {
  readonly id: string;
  play(args: VoiceArgs): VoiceHandle;
}

export const velocityGain = (vel: number) => (vel / 127) ** 1.5;

/**
 * Every instrument is tuned to its root note (C5 unless changed in Channel settings): on the
 * root it plays at its natural pitch, and each semitone away transposes it, like a sampler
 * following the keyboard.
 */
export const transpose = (pitch: number, tune: Tuning) => 2 ** ((pitch - tune.root) / 12 + tune.fine / 1200);

/** Higher notes are shorter and lower notes longer, as when a sample is pitched; within limits. */
export const timeScaleOf = (ratio: number) => Math.min(2, Math.max(0.5, 1 / ratio));

/** A frequency kept inside what the context can play. */
export const clampHz = (ctx: BaseAudioContext, f: number) => Math.min(ctx.sampleRate / 2 - 100, Math.max(20, f));

/** Two seconds of deterministic white noise, shared by the noise-based voices. */
export function makeNoise(ctx: BaseAudioContext): AudioBuffer {
  const buffer = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  let seed = 0x2f6b;
  for (let i = 0; i < data.length; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    data[i] = seed / 0x3fffffff - 1;
  }
  return buffer;
}

/** A looping noise source, so transposed-up noise (played faster) never runs out. */
export function noiseSource(
  ctx: BaseAudioContext,
  noise: AudioBuffer,
  when: number,
  length: number,
  offset: number,
  rate = 1,
) {
  const src = ctx.createBufferSource();
  src.buffer = noise;
  src.loop = true;
  src.playbackRate.value = rate;
  src.start(when, offset % (noise.duration - 0.01));
  src.stop(when + length);
  return src;
}

/** Offset into the noise buffer by tick, so repeated hits aren't sample-identical. */
export const noiseOffsetOf = (note: Note) => (note.tick % 9973) / 997;

/**
 * Each voice's fader: a gain after its envelope that only a fade touches. Fading on the envelope's
 * own gain (cancelScheduledValues, then a fall to 0) removed a decay still in progress, so a cut
 * hat or kick jumped back to full level until the fade (cross-check finding 50).
 */
const FADERS = new WeakMap<GainNode, GainNode>();

/** The voice's output gain, silent until its envelope starts, then its fader, then out. */
export function makeAmp(ctx: BaseAudioContext, out: AudioNode, when: number): GainNode {
  const amp = ctx.createGain();
  amp.gain.setValueAtTime(0, when);
  const fader = ctx.createGain();
  amp.connect(fader).connect(out);
  FADERS.set(amp, fader);
  return amp;
}

/** Fades a voice out from `at` (about 20 ms) on its fader, leaving its envelope alone. */
export function fadeOut(fader: GainNode, at: number) {
  fader.gain.cancelScheduledValues(at);
  fader.gain.setTargetAtTime(0, at, 0.006);
}

export interface Parts {
  readonly sources: AudioScheduledSourceNode[];
  readonly nodes: AudioNode[];
  readonly amp: GainNode;
  readonly end: number;
  readonly glide?: { ratio: number; end: number };
}

const CUT_FADE_S = 0.006;

export function handle(start: number, parts: Parts): VoiceHandle {
  const { sources, nodes, amp, end, glide } = parts;
  const fader = FADERS.get(amp) ?? amp;
  const cuts = new Set<{ at: number }>();
  let cutAt = Infinity;
  let fadeAt = Infinity;
  let done = false;
  const stop = (at: number) => {
    for (const s of sources) {
      try {
        s.stop(at);
      } catch {
        /* already stopped */
      }
    }
  };
  const cleanup = () => {
    if (done) return;
    done = true;
    for (const n of [...sources, ...nodes, amp]) n.disconnect();
    FADERS.get(amp)?.disconnect();
  };
  const last = sources[sources.length - 1];
  if (last) last.onended = cleanup;
  // Slide notes bend through each source's detune, on top of its own (unison spread, partials).
  const detunes = sources.flatMap((s) => {
    const p = (s as Partial<OscillatorNode>).detune;
    return p ? [{ p, base: p.value }] : [];
  });
  /** Slides on this voice, in time order; each ramps from the one before it. */
  const bends: { at: number; cents: number; dur: number }[] = [];
  const applyBends = (from: number) => {
    const before = bends.filter((b) => b.at < from).at(-1)?.cents ?? 0;
    for (const { p, base } of detunes) {
      p.cancelScheduledValues(from);
      p.setValueAtTime(base + before, from);
      let prev = before;
      for (const b of bends) {
        if (b.at < from) continue;
        p.setValueAtTime(base + prev, b.at);
        p.linearRampToValueAtTime(base + b.cents, b.at + Math.max(0.005, b.dur));
        prev = b.cents;
      }
    }
  };
  const scheduleCut = () => {
    if (done || fadeAt !== Infinity || cutAt <= amp.context.currentTime) return;
    let next = Infinity;
    for (const cut of cuts) next = Math.min(next, cut.at);
    if (next === cutAt) return;
    if (cutAt !== Infinity) fader.gain.cancelScheduledValues(cutAt);
    cutAt = next;
    if (cutAt !== Infinity) {
      fader.gain.setValueAtTime(1, cutAt);
      fader.gain.linearRampToValueAtTime(0, cutAt + CUT_FADE_S);
    }
  };
  return {
    start,
    end,
    cancel() {
      stop(0);
      cleanup();
    },
    fade(at: number) {
      if (done || at >= fadeAt) return;
      fadeAt = at;
      if (at < cutAt) fadeOut(fader, at);
      stop(Math.min(end, at + 0.04));
    },
    cut(at: number) {
      const cut = { at };
      cuts.add(cut);
      scheduleCut();
      return () => {
        cuts.delete(cut);
        scheduleCut();
      };
    },
    glideFrom(at: number) {
      return glide && at < glide.end && at <= cutAt && at < fadeAt ? glide.ratio : undefined;
    },
    bend(cents: number, at: number, dur: number) {
      if (done || !detunes.length) return () => {};
      const entry = { at, cents, dur };
      bends.push(entry);
      bends.sort((a, b) => a.at - b.at);
      applyBends(at);
      // Taking one slide back (a rescan cancels it) keeps the others, in whatever order they go.
      return () => {
        const i = bends.indexOf(entry);
        if (done || i < 0) return;
        bends.splice(i, 1);
        applyBends(at);
      };
    },
  };
}

const curves = new Map<number, Float32Array<ArrayBuffer>>();
/** A tanh saturation curve of strength `k` (cached per strength). */
export function saturationCurve(k: number): Float32Array<ArrayBuffer> {
  const key = Math.round(k * 100) / 100;
  let curve = curves.get(key);
  if (!curve) {
    const n = 1024;
    curve = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * 2 - 1;
      curve[i] = Math.tanh(key * x) / Math.tanh(key);
    }
    curves.set(key, curve);
  }
  return curve;
}
