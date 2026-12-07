/**
 * Mixer effects (the audio half; descriptions and parameters in `shared/devices.ts`). Each is
 * native Web Audio nodes between an input and an output, so live playback and offline rendering
 * share them. Parameter changes glide (no zipper noise).
 */
import { DELAY_BEATS, EFFECT_SPECS, type Effect } from "../../../shared/devices";
import { clipShape, delayTail, EQ_CUT_Q, EQ_CUT_STAGES, SAT_RANGE, satShape } from "./curves";
import { dspLoaded } from "../dsp/ready";

export interface EffectInstance {
  readonly input: AudioNode;
  readonly output: AudioNode;
  /** Applies parameter values (and the tempo, for the delay) from `at`. */
  set(param: (id: string) => number, bpm: number, at: number): void;
  /**
   * Automation (shared/automation.ts EFFECT_AUTOMATABLE): moves one parameter toward `value`
   * (its own units). `ramp` reaches it exactly at `at` (offline rendering); otherwise it glides
   * from `at` (live). `first` jumps there (the start of a clip in a render).
   */
  automate?(id: string, value: number, at: number, mode: AutoMode): void;
  /** What it is doing right now, for its picture (the compressor: input peak and gain reduction, dB). */
  meter?(): { inDb: number; reductionDb: number };
  /** The output's spectrum now, in dB per FFT bin (the EQ, behind its curve). */
  spectrum?(): { db: Float32Array; rate: number };
  dispose(): void;
}

export type AutoMode = "glide" | "ramp" | "jump";

/** Moves an AudioParam for automation: glide (live), ramp to it by `at`, or jump at `at`. */
export function moveParam(p: AudioParam, v: number, at: number, mode: AutoMode) {
  if (mode === "jump") p.setValueAtTime(v, at);
  else if (mode === "ramp") p.linearRampToValueAtTime(v, at);
  else p.setTargetAtTime(v, at, 0.03);
}

export interface EffectDevice {
  readonly id: Effect;
  create(ctx: BaseAudioContext): EffectInstance;
}

const GLIDE = 0.015;
const dbToGain = (db: number) => 10 ** (db / 20);
/** Parameters already set once: later changes glide; the first is immediate (no swoop from a node's default). */
const started = new WeakSet<AudioParam>();
export const glide = (p: AudioParam, v: number, at: number, tau = GLIDE) => {
  if (!started.has(p)) {
    started.add(p);
    p.cancelScheduledValues(0);
    p.value = v;
    return;
  }
  p.setTargetAtTime(v, at, tau);
};

/** Dry and wet paths summed into one output, with a 0–100 % mix. */
function wetDry(ctx: BaseAudioContext) {
  const input = ctx.createGain();
  const output = ctx.createGain();
  const dry = ctx.createGain();
  const wet = ctx.createGain();
  input.connect(dry).connect(output);
  wet.connect(output);
  return {
    input,
    output,
    wet,
    mix(pct: number, at: number) {
      glide(dry.gain, 1 - pct / 100, at);
      glide(wet.gain, pct / 100, at);
    },
    automateMix(pct: number, at: number, mode: AutoMode) {
      moveParam(dry.gain, 1 - pct / 100, at, mode);
      moveParam(wet.gain, pct / 100, at, mode);
    },
    nodes: [input, output, dry, wet] as AudioNode[],
  };
}

const eq: EffectDevice = {
  id: "eq",
  create(ctx) {
    const input = ctx.createGain();
    const output = ctx.createGain();
    // Each cut is up to four identical filters in a row (12, 24 or 48 dB per octave), Butterworth
    // (-3.01 dB resonance: flat, no bump at the corner). Unused stages are left out of the chain.
    const cut = (type: BiquadFilterType) =>
      Array.from({ length: 4 }, () => {
        const f = ctx.createBiquadFilter();
        f.type = type;
        f.Q.value = EQ_CUT_Q;
        return f;
      });
    const lowcuts = cut("highpass");
    const highcuts = cut("lowpass");
    const low = ctx.createBiquadFilter();
    low.type = "lowshelf";
    const mid = ctx.createBiquadFilter();
    mid.type = "peaking";
    const high = ctx.createBiquadFilter();
    high.type = "highshelf";
    // What comes out, for the spectrum behind the picture (read only while the card is open). It
    // hangs off an inner node, so the mixer rewiring `output` doesn't cut it off.
    const tap = ctx.createGain();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 4096;
    analyser.smoothingTimeConstant = 0.75;
    tap.connect(output);
    tap.connect(analyser);
    let stages = 0;
    const wire = (n: number) => {
      if (n === stages) return;
      stages = n;
      [input, ...lowcuts, low, mid, high, ...highcuts].forEach((node) => node.disconnect());
      const chain: AudioNode[] = [input, ...lowcuts.slice(0, n), low, mid, high, ...highcuts.slice(0, n), tap];
      for (let k = 1; k < chain.length; k++) chain[k - 1]!.connect(chain[k]!);
    };
    wire(1);
    const nyquist = ctx.sampleRate / 2 - 100;
    const spectrumData = new Float32Array(analyser.frequencyBinCount);
    return {
      input,
      output,
      spectrum() {
        analyser.getFloatFrequencyData(spectrumData);
        return { db: spectrumData, rate: ctx.sampleRate };
      },
      set(p, _bpm, at) {
        wire(EQ_CUT_STAGES[p("slope")] ?? 1);
        for (const f of lowcuts) glide(f.frequency, p("lowcut"), at);
        glide(low.frequency, p("lowf"), at);
        glide(low.gain, p("low"), at);
        glide(mid.frequency, p("midf"), at);
        glide(mid.gain, p("mid"), at);
        glide(mid.Q, p("q"), at);
        glide(high.frequency, Math.min(nyquist, p("highf")), at);
        glide(high.gain, p("high"), at);
        for (const f of highcuts) glide(f.frequency, Math.min(nyquist, p("highcut")), at);
      },
      automate(id, value, at, mode) {
        const one = { lowf: low.frequency, low: low.gain, midf: mid.frequency, mid: mid.gain, q: mid.Q, highf: high.frequency, high: high.gain }[id];
        if (one) moveParam(one, id.endsWith("f") ? Math.min(nyquist, value) : value, at, mode);
        else if (id === "lowcut") for (const f of lowcuts) moveParam(f.frequency, value, at, mode);
        else if (id === "highcut") for (const f of highcuts) moveParam(f.frequency, Math.min(nyquist, value), at, mode);
      },
      dispose: () => [input, output, tap, analyser, low, mid, high, ...lowcuts, ...highcuts].forEach((n) => n.disconnect()),
    };
  },
};

const comp: EffectDevice = {
  id: "comp",
  create(ctx) {
    if (dspLoaded(ctx)) return dspComp(ctx);
    // Fallback (no AudioWorklet): the browser's compressor, which adds its own makeup gain.
    const input = ctx.createGain();
    const c = ctx.createDynamicsCompressor();
    c.knee.value = 6;
    const makeup = ctx.createGain();
    // A tap on the input, for the picture's level point.
    const tap = ctx.createAnalyser();
    tap.fftSize = 256;
    const data = new Float32Array(tap.fftSize);
    input.connect(c).connect(makeup);
    input.connect(tap);
    return {
      input,
      output: makeup,
      meter() {
        tap.getFloatTimeDomainData(data);
        let peak = 0;
        for (const v of data) peak = Math.max(peak, Math.abs(v));
        return { inDb: peak > 0 ? 20 * Math.log10(peak) : -Infinity, reductionDb: c.reduction };
      },
      set(p, _bpm, at) {
        glide(c.threshold, p("threshold"), at);
        glide(c.ratio, p("ratio"), at);
        c.attack.setValueAtTime(p("attack") / 1000, at);
        c.release.setValueAtTime(p("release") / 1000, at);
        glide(makeup.gain, dbToGain(p("makeup")), at);
      },
      automate(id, value, at, mode) {
        if (id === "threshold") moveParam(c.threshold, value, at, mode);
        else if (id === "makeup") moveParam(makeup.gain, dbToGain(value), at, mode);
      },
      dispose: () => [input, c, makeup, tap].forEach((n) => n.disconnect()),
    };
  },
};

/**
 * The compressor on DAWble's own processor (../dsp/worklet.ts): the picture's curve exactly, no
 * hidden makeup (effects cross-check change 1). Makeup is a gain after it.
 */
function dspComp(ctx: BaseAudioContext): EffectInstance {
  const input = ctx.createGain();
  const c = new AudioWorkletNode(ctx, "dawble-comp", { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] });
  const makeup = ctx.createGain();
  input.connect(c).connect(makeup);
  const param = (name: string) => c.parameters.get(name)!;
  // The latest report from the audio thread: the input's peak and the most reduction, about every 21 ms.
  let last = { inDb: -Infinity, reductionDb: 0 };
  c.port.onmessage = (e: MessageEvent<[number, number]>) => (last = { inDb: e.data[0], reductionDb: e.data[1] });
  return {
    input,
    output: makeup,
    meter: () => last,
    set(p, _bpm, at) {
      glide(param("threshold"), p("threshold"), at);
      glide(param("ratio"), p("ratio"), at);
      param("attack").setValueAtTime(p("attack") / 1000, at);
      param("release").setValueAtTime(p("release") / 1000, at);
      glide(makeup.gain, dbToGain(p("makeup")), at);
    },
    automate(id, value, at, mode) {
      if (id === "threshold") moveParam(param("threshold"), value, at, mode);
      else if (id === "makeup") moveParam(makeup.gain, dbToGain(value), at, mode);
    },
    dispose: () => {
      c.port.onmessage = null;
      [input, c, makeup].forEach((n) => n.disconnect());
    },
  };
}

/**
 * A stereo impulse: decaying noise, a little different per side for width, with the damping
 * built in: the noise is smoothed more and more along the tail, so highs die away faster than
 * lows, as in a room (effects cross-check change 9). Its brightness starts at `damp` Hz and ends
 * near a quarter of it.
 */
function impulse(ctx: BaseAudioContext, seconds: number, damp: number): AudioBuffer {
  const length = Math.max(1, Math.round(ctx.sampleRate * seconds));
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const data = buffer.getChannelData(c);
    let seed = c ? 0x51f3 : 0x2a7b;
    let smooth = 0;
    for (let i = 0; i < length; i++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      const t = i / length;
      // One-pole low-pass whose corner falls from `damp` to a quarter of it over the tail.
      const corner = damp * 4 ** -t;
      const a = Math.exp((-2 * Math.PI * corner) / ctx.sampleRate);
      smooth = a * smooth + (1 - a) * (seed / 0x3fffffff - 1);
      // -60 dB at the end of the decay. Smoothing white noise lowers its level by sqrt((1-a)/(1+a)): made up.
      data[i] = smooth * Math.sqrt((1 + a) / (1 - a + 1e-9)) * Math.exp(-6.9 * t);
    }
  }
  return buffer;
}

/** A new impulse fades in over this long while the old one fades out: no cut or click on edits. */
const IMPULSE_FADE_S = 0.08;

const reverb: EffectDevice = {
  id: "reverb",
  create(ctx) {
    const wd = wetDry(ctx);
    const pre = ctx.createDelay(0.5);
    // Two convolvers: the one playing, and the next one fading in when the decay or damping changes.
    const sides = [0, 1].map(() => {
      const conv = ctx.createConvolver();
      const gain = ctx.createGain();
      gain.gain.value = 0;
      pre.connect(conv).connect(gain).connect(wd.wet);
      return { conv, gain };
    });
    let current = 0;
    wd.input.connect(pre);
    let made = { decay: 0, damp: 0 };
    return {
      input: wd.input,
      output: wd.output,
      set(p, _bpm, at) {
        const decay = p("decay") / 1000;
        const damp = Math.min(ctx.sampleRate / 2 - 100, p("damp"));
        // A new impulse only when the decay or damping really changed (it takes a moment to make).
        if (Math.abs(decay - made.decay) > made.decay * 0.03 || Math.abs(damp - made.damp) > made.damp * 0.03) {
          const first = made.decay === 0;
          made = { decay, damp };
          const next = first ? current : 1 - current;
          sides[next]!.conv.buffer = impulse(ctx, decay, damp);
          if (first) sides[next]!.gain.gain.value = 1;
          else {
            const now = Math.max(at, ctx.currentTime);
            sides[current]!.gain.gain.setValueAtTime(1, now);
            sides[current]!.gain.gain.linearRampToValueAtTime(0, now + IMPULSE_FADE_S);
            sides[next]!.gain.gain.setValueAtTime(0, now);
            sides[next]!.gain.gain.linearRampToValueAtTime(1, now + IMPULSE_FADE_S);
            current = next;
          }
        }
        pre.delayTime.setValueAtTime(p("predelay") / 1000, at);
        wd.mix(p("mix"), at);
      },
      automate(id, value, at, mode) {
        if (id === "mix") wd.automateMix(value, at, mode);
      },
      dispose: () => [...wd.nodes, pre, ...sides.flatMap((x) => [x.conv, x.gain])].forEach((n) => n.disconnect()),
    };
  },
};

/**
 * A soft limiter in the echo loop: repeats round off at full scale instead of growing, so feedback
 * can reach 100 %. Its input is scaled down by LOOP_RANGE first, so quiet echoes pass unchanged
 * (tanh is 1:1 near zero) and only levels near full scale are bent.
 */
const LOOP_RANGE = 4;
let loopCurve: Float32Array<ArrayBuffer> | null = null;
const feedbackLimiter = () => {
  if (!loopCurve) {
    loopCurve = new Float32Array(4096);
    for (let i = 0; i < loopCurve.length; i++) loopCurve[i] = Math.tanh(((i / (loopCurve.length - 1)) * 2 - 1) * LOOP_RANGE);
  }
  return loopCurve;
};

const delay: EffectDevice = {
  id: "delay",
  create(ctx) {
    const wd = wetDry(ctx);
    const split = ctx.createChannelSplitter(2);
    const merge = ctx.createChannelMerger(2);
    wd.input.connect(split);
    merge.connect(wd.wet);
    // One echo line per side: delay, then damping (high cut), low cut and the loop limiter.
    const lines = [0, 1].map((side) => {
      const line = ctx.createDelay(8);
      const damp = ctx.createBiquadFilter();
      damp.type = "lowpass";
      const lowcut = ctx.createBiquadFilter();
      lowcut.type = "highpass";
      lowcut.Q.value = EQ_CUT_Q;
      const scale = ctx.createGain();
      scale.gain.value = 1 / LOOP_RANGE;
      const limit = ctx.createWaveShaper();
      limit.curve = feedbackLimiter();
      const feedback = ctx.createGain();
      line.connect(damp).connect(lowcut).connect(scale).connect(limit);
      limit.connect(merge, 0, side);
      limit.connect(feedback);
      // Into this side's line: its own input (normal) or both sides summed (ping-pong, left only).
      const own = ctx.createGain();
      const sum = ctx.createGain();
      split.connect(own, side);
      split.connect(sum, 0);
      split.connect(sum, 1);
      own.connect(line);
      sum.connect(line);
      // Feedback back into its own line (normal) or across to the other side (ping-pong).
      const self = ctx.createGain();
      const cross = ctx.createGain();
      feedback.connect(self).connect(line);
      return { line, damp, lowcut, scale, limit, feedback, own, sum, self, cross };
    });
    lines[0]!.feedback.connect(lines[0]!.cross).connect(lines[1]!.line);
    lines[1]!.feedback.connect(lines[1]!.cross).connect(lines[0]!.line);
    return {
      input: wd.input,
      output: wd.output,
      set(p, bpm, at) {
        const beats = DELAY_BEATS[p("time")] ?? 1;
        const ping = p("pingpong") === 1;
        lines.forEach((l, side) => {
          glide(l.line.delayTime, Math.min(8, (beats * 60) / bpm), at);
          glide(l.feedback.gain, p("feedback") / 100, at);
          glide(l.damp.frequency, Math.min(ctx.sampleRate / 2 - 100, p("damp")), at);
          glide(l.lowcut.frequency, p("lowcut"), at);
          glide(l.own.gain, ping ? 0 : 1, at);
          // Ping-pong: the sound starts on the left and each repeat crosses over.
          glide(l.sum.gain, ping && side === 0 ? 0.5 : 0, at);
          glide(l.self.gain, ping ? 0 : 1, at);
          glide(l.cross.gain, ping ? 1 : 0, at);
        });
        wd.mix(p("mix"), at);
      },
      automate(id, value, at, mode) {
        if (id === "mix") wd.automateMix(value, at, mode);
        else if (id === "feedback") for (const l of lines) moveParam(l.feedback.gain, value / 100, at, mode);
      },
      dispose: () =>
        [...wd.nodes, split, merge, ...lines.flatMap((l) => [l.line, l.damp, l.lowcut, l.scale, l.limit, l.feedback, l.own, l.sum, l.self, l.cross])].forEach((n) =>
          n.disconnect(),
        ),
    };
  },
};

const sat: EffectDevice = {
  id: "sat",
  create(ctx) {
    const wd = wetDry(ctx);
    const pre = ctx.createGain();
    const shaper = ctx.createWaveShaper();
    shaper.oversample = "4x";
    const post = ctx.createGain();
    wd.input.connect(pre).connect(shaper).connect(post).connect(wd.wet);
    return {
      input: wd.input,
      output: wd.output,
      set(p, _bpm, at) {
        const k = 0.5 + (p("drive") / 100) * 6;
        shaper.curve = satCurve(p("shape"), k);
        // Drive raises the level into the curve (scaled into its ±SAT_RANGE); the output knob trims it back.
        glide(pre.gain, (1 + p("drive") / 50) / SAT_RANGE, at);
        glide(post.gain, dbToGain(p("output")) / (1 + p("drive") / 100), at);
        wd.mix(p("mix"), at);
      },
      automate(id, value, at, mode) {
        if (id === "mix") wd.automateMix(value, at, mode);
      },
      dispose: () => [...wd.nodes, pre, shaper, post].forEach((n) => n.disconnect()),
    };
  },
};

const satCurves = new Map<string, Float32Array<ArrayBuffer>>();
/** The saturation's WaveShaper curve over -SAT_RANGE..SAT_RANGE, made once per setting (curves.ts satShape). */
function satCurve(shape: number, k: number): Float32Array<ArrayBuffer> {
  const key = `${shape}/${Math.round(k * 100) / 100}`;
  let curve = satCurves.get(key);
  if (!curve) {
    const n = 8192;
    curve = new Float32Array(n);
    for (let i = 0; i < n; i++) curve[i] = satShape(shape, k, ((i / (n - 1)) * 2 - 1) * SAT_RANGE);
    satCurves.set(key, curve);
  }
  return curve;
}

/** How far above 0 dB the clipper's curve reaches (+24 dB, its largest input gain). */
const CLIP_RANGE = 16;
const clipCurves = new Map<string, Float32Array<ArrayBuffer>>();
/** The clipper's WaveShaper curve over -CLIP_RANGE..CLIP_RANGE, made once per setting. */
function clipCurve(ceilingDb: number, soft: number): Float32Array<ArrayBuffer> {
  const key = `${ceilingDb}/${soft}`;
  let curve = clipCurves.get(key);
  if (!curve) {
    // 16,384 points: smooth even at the lowest ceilings (effects cross-check change 14).
    const n = 16384;
    const c = dbToGain(ceilingDb);
    curve = new Float32Array(n);
    for (let i = 0; i < n; i++) curve[i] = clipShape(((i / (n - 1)) * 2 - 1) * CLIP_RANGE, c, soft);
    clipCurves.set(key, curve);
  }
  return curve;
}

const clip: EffectDevice = {
  id: "clip",
  create(ctx) {
    // Input gain, scaled into the curve's range; the curve; output gain. Oversampled so the
    // corners it adds don't fold back as aliasing.
    const pre = ctx.createGain();
    const shaper = ctx.createWaveShaper();
    shaper.oversample = "4x";
    const post = ctx.createGain();
    pre.connect(shaper).connect(post);
    return {
      input: pre,
      output: post,
      set(p, _bpm, at) {
        shaper.curve = clipCurve(p("ceiling"), p("soft"));
        glide(pre.gain, dbToGain(p("gain")) / CLIP_RANGE, at);
        glide(post.gain, dbToGain(p("output")), at);
      },
      dispose: () => [pre, shaper, post].forEach((n) => n.disconnect()),
    };
  },
};

export const EFFECT_DEVICES: Readonly<Record<Effect, EffectDevice>> = { eq, comp, reverb, delay, sat, clip };

/** Longest tail an effect may add after the music stops (reverb decay, delay echoes), for rendering. */
export const tailOf = (device: string, param: (id: string) => number, bpm = 120) =>
  device === "reverb" ? (param("decay") + param("predelay")) / 1000 : device === "delay" ? delayTail(param, bpm) : 0;

export const effectIds = EFFECT_SPECS.map((e) => e.id);
