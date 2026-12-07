/**
 * DAWble's own audio processing, run in the audio thread (an AudioWorklet module, loaded once per
 * audio context by ./load.ts). Three processors (effects cross-check changes 1–3):
 * - "dawble-comp": the compressor, with exactly the picture's curve (./gain.ts) and no hidden
 *   makeup. Peak detector over both sides (linked), attack and release on the gain reduction.
 * - "dawble-limiter": the master limiter. Looks 5 ms ahead so it is turned down before a peak
 *   arrives, keeps every sample at or under -1 dBFS, and adds no makeup.
 * - "dawble-meter": peak level of each side over every sample, sent about 47 times a second
 *   (the analyser it replaces read 256 samples a frame and missed short peaks).
 */
import { LIMITER_CEILING_DB, LIMITER_LOOKAHEAD_S, LIMITER_RELEASE_S, compGainDb } from "./gain";

// The AudioWorklet global scope (not in TypeScript's DOM types).
declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, ctor: unknown): void;
type Params = Record<string, Float32Array>;

/** Samples between level reports: 8 render quanta (about 21 ms at 48 kHz). */
const REPORT_EVERY = 1024;
const KNEE_DB = 6;

class CompProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: "threshold", defaultValue: -18, minValue: -100, maxValue: 0, automationRate: "k-rate" },
      { name: "ratio", defaultValue: 4, minValue: 1, maxValue: 20, automationRate: "k-rate" },
      { name: "attack", defaultValue: 0.01, minValue: 0.0001, maxValue: 1, automationRate: "k-rate" },
      { name: "release", defaultValue: 0.15, minValue: 0.001, maxValue: 2, automationRate: "k-rate" },
    ];
  }
  /** The gain reduction now (dB, 0 or below). */
  private env = 0;
  private peakIn = 0;
  private maxReduction = 0;
  private count = 0;

  process(inputs: Float32Array[][], outputs: Float32Array[][], p: Params): boolean {
    const input = inputs[0] ?? [];
    const output = outputs[0] ?? [];
    const n = output[0]?.length ?? 128;
    const threshold = p.threshold![0]!;
    const ratio = p.ratio![0]!;
    const att = Math.exp(-1 / (p.attack![0]! * sampleRate));
    const rel = Math.exp(-1 / (p.release![0]! * sampleRate));
    const l = input[0];
    const r = input[1] ?? l;
    for (let i = 0; i < n; i++) {
      const x = Math.max(l ? Math.abs(l[i]!) : 0, r ? Math.abs(r[i]!) : 0);
      const inDb = x > 1e-6 ? 20 * Math.log10(x) : -120;
      const target = compGainDb(inDb, threshold, ratio, KNEE_DB);
      // Falling (more reduction) at the attack speed, recovering at the release speed.
      this.env = target + (this.env - target) * (target < this.env ? att : rel);
      const g = 10 ** (this.env / 20);
      for (let c = 0; c < output.length; c++) {
        const src = input[c] ?? input[0];
        output[c]![i] = src ? src[i]! * g : 0;
      }
      if (x > this.peakIn) this.peakIn = x;
      if (this.env < this.maxReduction) this.maxReduction = this.env;
    }
    this.count += n;
    if (this.count >= REPORT_EVERY) {
      this.port.postMessage([this.peakIn > 0 ? 20 * Math.log10(this.peakIn) : -Infinity, this.maxReduction]);
      this.count = 0;
      this.peakIn = 0;
      this.maxReduction = 0;
    }
    return true;
  }
}

class LimiterProcessor extends AudioWorkletProcessor {
  private readonly ceiling = 10 ** (LIMITER_CEILING_DB / 20);
  /** Look-ahead in samples: the output is the input this many samples late. */
  private readonly ahead = Math.max(1, Math.round(LIMITER_LOOKAHEAD_S * sampleRate));
  private readonly rel = Math.exp(-1 / (LIMITER_RELEASE_S * sampleRate));
  /** Delay lines for the two sides, and the gain each sample needs (ring buffers). */
  private readonly delayL: Float32Array;
  private readonly delayR: Float32Array;
  private readonly need: Float32Array;
  /** The held gains for the moving average (the last `ahead` of them) and their sum. */
  private readonly held: Float32Array;
  private heldSum: number;
  private pos = 0;
  private gain = 1;
  /** Indices into `need` of a sliding minimum (a monotonic queue). */
  private readonly queue: Int32Array;
  private qHead = 0;
  private qTail = 0;
  private t = 0;

  constructor() {
    super();
    const size = this.ahead + 1;
    this.delayL = new Float32Array(size);
    this.delayR = new Float32Array(size);
    this.need = new Float32Array(size).fill(1);
    this.held = new Float32Array(this.ahead).fill(1);
    this.heldSum = this.ahead;
    this.queue = new Int32Array(size + 1);
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const input = inputs[0] ?? [];
    const output = outputs[0] ?? [];
    const n = output[0]?.length ?? 128;
    const l = input[0];
    const r = input[1] ?? l;
    const size = this.ahead + 1;
    const qSize = this.queue.length;
    for (let i = 0; i < n; i++) {
      const xl = l ? l[i]! : 0;
      const xr = r ? r[i]! : 0;
      const peak = Math.max(Math.abs(xl), Math.abs(xr));
      const slot = this.t % size;
      // The output is the sample from `ahead` samples ago (the oldest in the ring).
      const outL = this.delayL[slot]!;
      const outR = this.delayR[slot]!;
      this.delayL[slot] = xl;
      this.delayR[slot] = xr;
      this.need[slot] = peak > this.ceiling ? this.ceiling / peak : 1;
      // Sliding minimum of the needed gain over the last `ahead + 1` samples: the delayed sample
      // and every sample after it, up to now.
      while (this.qTail !== this.qHead && this.need[this.queue[(this.qTail - 1 + qSize) % qSize]! % size]! >= this.need[slot]!)
        this.qTail = (this.qTail - 1 + qSize) % qSize;
      this.queue[this.qTail] = this.t;
      this.qTail = (this.qTail + 1) % qSize;
      while (this.queue[this.qHead]! <= this.t - size) this.qHead = (this.qHead + 1) % qSize;
      const min = this.need[this.queue[this.qHead]! % size]!;
      // A moving average of that minimum over `ahead` samples: a smooth fade down that is
      // complete when the peak comes out (each averaged value already covers it).
      this.heldSum += min - this.held[this.pos]!;
      this.held[this.pos] = min;
      this.pos = (this.pos + 1) % this.ahead;
      const smooth = this.heldSum / this.ahead;
      // Down at once (the average already ramps), back up at the release speed.
      this.gain = smooth < this.gain ? smooth : smooth + (this.gain - smooth) * this.rel;
      const g = Math.min(this.gain, smooth);
      // A last guard against rounding: never past the ceiling.
      const yl = Math.max(-this.ceiling, Math.min(this.ceiling, outL * g));
      const yr = Math.max(-this.ceiling, Math.min(this.ceiling, outR * g));
      if (output[0]) output[0][i] = yl;
      if (output[1]) output[1][i] = yr;
      this.t++;
    }
    return true;
  }
}

class MeterProcessor extends AudioWorkletProcessor {
  private readonly peak = [0, 0];
  /** Sum of squares since the last report, for the RMS (average) level. */
  private readonly squares = [0, 0];
  private count = 0;

  process(inputs: Float32Array[][]): boolean {
    const input = inputs[0] ?? [];
    const n = input[0]?.length ?? 128;
    for (let c = 0; c < 2; c++) {
      const data = input[c] ?? input[0];
      if (!data) continue;
      let p = this.peak[c]!;
      let sq = this.squares[c]!;
      for (let i = 0; i < data.length; i++) {
        const v = data[i]!;
        const a = Math.abs(v);
        if (a > p) p = a;
        sq += v * v;
      }
      this.peak[c] = p;
      this.squares[c] = sq;
    }
    this.count += n;
    if (this.count >= REPORT_EVERY) {
      // Peak left and right, then RMS left and right.
      this.port.postMessage([this.peak[0], this.peak[1], Math.sqrt(this.squares[0]! / this.count), Math.sqrt(this.squares[1]! / this.count)]);
      this.peak[0] = this.peak[1] = 0;
      this.squares[0] = this.squares[1] = 0;
      this.count = 0;
    }
    return true;
  }
}

/** One biquad section (RBJ cookbook, direct form I) for the K-weighting filter. */
class Biquad {
  private x1 = 0;
  private x2 = 0;
  private y1 = 0;
  private y2 = 0;
  constructor(private readonly b: [number, number, number], private readonly a: [number, number]) {}
  run(x: number) {
    const y = this.b[0] * x + this.b[1] * this.x1 + this.b[2] * this.x2 - this.a[0] * this.y1 - this.a[1] * this.y2;
    this.x2 = this.x1;
    this.x1 = x;
    this.y2 = this.y1;
    this.y1 = y;
    return y;
  }
}

/** BS.1770's K-weighting for a sample rate: a high shelf (+4 dB above about 1.7 kHz), then a high-pass at 38 Hz. */
function kWeighting(rate: number): [Biquad, Biquad] {
  const shelf = (() => {
    const f0 = 1681.974450955533, gain = 3.999843853973347, q = 0.7071752369554196;
    const A = 10 ** (gain / 40), w0 = (2 * Math.PI * f0) / rate, alpha = Math.sin(w0) / (2 * q), cos = Math.cos(w0);
    const a0 = A + 1 - (A - 1) * cos + 2 * Math.sqrt(A) * alpha;
    return new Biquad(
      [(A * (A + 1 + (A - 1) * cos + 2 * Math.sqrt(A) * alpha)) / a0, (-2 * A * (A - 1 + (A + 1) * cos)) / a0, (A * (A + 1 + (A - 1) * cos - 2 * Math.sqrt(A) * alpha)) / a0],
      [(2 * (A - 1 - (A + 1) * cos)) / a0, (A + 1 - (A - 1) * cos - 2 * Math.sqrt(A) * alpha) / a0],
    );
  })();
  const highpass = (() => {
    const f0 = 38.13547087602444, q = 0.5003270373238773;
    const w0 = (2 * Math.PI * f0) / rate, alpha = Math.sin(w0) / (2 * q), cos = Math.cos(w0);
    const a0 = 1 + alpha;
    return new Biquad([(1 + cos) / 2 / a0, -(1 + cos) / a0, (1 + cos) / 2 / a0], [(-2 * cos) / a0, (1 - alpha) / a0]);
  })();
  return [shelf, highpass];
}

/**
 * "dawble-loudness": the master's loudness, as streaming services measure it (BS.1770 / EBU R128):
 * momentary (the last 400 ms), short-term (the last 3 s) and integrated (since the last reset,
 * gated at -70 LUFS and then 10 LU below the average), in LUFS, plus the highest sample peak
 * (dBFS; not true peak). Reported every 100 ms. The message "reset" starts integrated and peak again.
 */
class LoudnessProcessor extends AudioWorkletProcessor {
  private readonly filters = [kWeighting(sampleRate), kWeighting(sampleRate)];
  private readonly block = Math.round(sampleRate / 10);
  private sum = 0;
  private count = 0;
  /** Mean squares of the last 30 100-ms blocks (3 s). */
  private readonly recent: number[] = [];
  /** Mean squares of every 400-ms window since the reset (100-ms steps), for integrated loudness. */
  private gated: number[] = [];
  private peak = 0;

  constructor() {
    super();
    this.port.onmessage = (e: MessageEvent) => {
      if (e.data === "reset") {
        this.gated = [];
        this.peak = 0;
      }
    };
  }

  process(inputs: Float32Array[][]): boolean {
    const input = inputs[0] ?? [];
    const n = input[0]?.length ?? 128;
    for (let i = 0; i < n; i++) {
      for (let c = 0; c < 2; c++) {
        const data = input[c] ?? input[0];
        const x = data ? data[i]! : 0;
        const a = Math.abs(x);
        if (a > this.peak) this.peak = a;
        const [shelf, hp] = this.filters[c]!;
        const y = hp.run(shelf.run(x));
        this.sum += y * y;
      }
      if (++this.count >= this.block) {
        this.recent.push(this.sum / this.count);
        if (this.recent.length > 30) this.recent.shift();
        this.sum = 0;
        this.count = 0;
        const last4 = this.recent.slice(-4);
        if (last4.length === 4) this.gated.push(last4.reduce((x, y) => x + y, 0) / 4);
        this.report();
      }
    }
    return true;
  }

  private report() {
    const lufs = (ms: number) => (ms > 0 ? -0.691 + 10 * Math.log10(ms) : -Infinity);
    const mean = (xs: readonly number[]) => (xs.length ? xs.reduce((x, y) => x + y, 0) / xs.length : 0);
    const momentary = lufs(mean(this.recent.slice(-4)));
    const shortTerm = lufs(mean(this.recent));
    // Gating: absolute at -70 LUFS, then relative at 10 LU below the average of what passed.
    const loud = this.gated.filter((ms) => lufs(ms) > -70);
    const relative = lufs(mean(loud)) - 10;
    const integrated = lufs(mean(loud.filter((ms) => lufs(ms) > relative)));
    this.port.postMessage({ momentary, shortTerm, integrated, peak: this.peak > 0 ? 20 * Math.log10(this.peak) : -Infinity });
  }
}

registerProcessor("dawble-loudness", LoudnessProcessor);
registerProcessor("dawble-comp", CompProcessor);
registerProcessor("dawble-limiter", LimiterProcessor);
registerProcessor("dawble-meter", MeterProcessor);
