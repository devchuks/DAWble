/**
 * The audio graph for any context, live or offline (docs/06-audio-engine.md#engine-parts).
 *
 * Channels: voices → strip (mute/solo, volume, pan) → their mixer track (FL's channel routing).
 * Mixer tracks (FL's inserts; 0 is the master): input → effects in slot order → fader → pan →
 * mute → the master's input (inserts) or the limiter (master). Sends leave after the mute,
 * post-fader, and only go to higher inserts, so routing never loops. Audio clips play into the
 * master. Each track has a meter per side (left, right).
 */
import { paramSpec, readParam } from "../../shared/devices";
import { FX_SLOTS, INSERTS, type ChannelIndex, type ChannelInfo, type MixerTrack } from "../../shared/schema";
import { instrumentLevel, makeNoise } from "./devices";
import { EFFECT_DEVICES, glide, moveParam, tailOf, type AutoMode, type EffectInstance } from "./effects";
import type { AutoTarget } from "../../shared/automation";
import { dspLoaded } from "./dsp/ready";

/** A track's level reports from the meter processor. */
interface TrackLevel {
  /** Peak left, peak right, RMS left, RMS right. */
  latest: Level;
  fresh: boolean;
  shown: Level;
}
/** The master's loudness in LUFS (momentary, short-term, integrated) and its highest sample peak in dBFS. */
export interface Loudness {
  readonly momentary: number;
  readonly shortTerm: number;
  readonly integrated: number;
  readonly peak: number;
}
/** A track's level: peak left and right, then RMS (average) left and right, 0–1+. */
export type Level = [number, number, number, number];

const MASTER_DB = -3;
export const db = (d: number) => 10 ** (d / 20);

/** Channel volume knob (0–125 %) to gain on top of the instrument's mix level: a squared taper. */
export const volumeGain = (c: ChannelInfo) => db(c.audioClip ? 0 : instrumentLevel(c)) * (c.vol / 100) ** 2;
/** Mixer fader (0–125 %) to gain: the same taper. */
export const faderGain = (vol: number) => (vol / 100) ** 2;

/** One channel: voices → input (mute/solo) → vol (volume) → pan → its mixer track. */
export interface Strip {
  /** Where the channel's voices connect. */
  readonly input: GainNode;
  readonly vol: GainNode;
  readonly pan: StereoPannerNode;
  out: number;
}

/**
 * Stereo separation as a mid/side mix: L' = a·L + b·R and R' = b·L + a·R, with width
 * w = 1 + sep/100 (0 mono, 1 unchanged, 2 twice the side signal), a = (1 + w)/2, b = (1 − w)/2.
 */
export const widthGains = (sep: number) => {
  const w = 1 + Math.max(-100, Math.min(100, sep)) / 100;
  return { same: (1 + w) / 2, cross: (1 - w) / 2 };
};

interface Width {
  readonly input: GainNode;
  readonly output: ChannelMergerNode;
  readonly same: readonly [GainNode, GainNode];
  readonly cross: readonly [GainNode, GainNode];
}

function makeWidth(ctx: BaseAudioContext): Width {
  // Two channels in, mono up-mixed to both, so a mono source isn't treated as left only.
  const input = ctx.createGain();
  input.channelCount = 2;
  input.channelCountMode = "explicit";
  input.channelInterpretation = "speakers";
  const split = ctx.createChannelSplitter(2);
  const output = ctx.createChannelMerger(2);
  input.connect(split);
  const same = [ctx.createGain(), ctx.createGain()] as const;
  const cross = [ctx.createGain(), ctx.createGain()] as const;
  cross.forEach((g) => (g.gain.value = 0));
  split.connect(same[0], 0).connect(output, 0, 0);
  split.connect(same[1], 1).connect(output, 0, 1);
  split.connect(cross[0], 1).connect(output, 0, 0); // R into L
  split.connect(cross[1], 0).connect(output, 0, 1); // L into R
  return { input, output, same, cross };
}

interface Track {
  readonly input: GainNode;
  readonly fader: GainNode;
  readonly width: Width;
  readonly pan: StereoPannerNode;
  readonly mute: GainNode;
  /** Left and right meters: an analyser on each side of the track's output (fallback). */
  readonly meters: readonly [AnalyserNode, AnalyserNode];
  /** The level from DAWble's meter processor, where loaded (every sample, not 256 a frame). */
  level?: TrackLevel;
  /** The effect chain, slot by slot (null where a slot is empty). */
  effects: ({ device: string; off: boolean; inst: EffectInstance } | null)[];
  readonly sends: Map<number, GainNode>;
  /** The level each send was last set to (0 = off), for solo. */
  readonly sendLevels: Map<number, number>;
}

const paramReader = (device: string, params: Readonly<Record<string, number>>) => (id: string) => {
  const spec = paramSpec(device, id);
  return spec ? readParam(spec, params[id]) : 0;
};

export class Mixer {
  /** Where audio clips play into: the master's input. */
  readonly audioInput: GainNode;
  /** Shared noise for the noise-based instruments. */
  readonly noise: AudioBuffer;
  private readonly strips = new Map<ChannelIndex, Strip>();
  /** Each channel's instrument memory (glide), per mixer so an export doesn't disturb playback. */
  private readonly tracks: Track[] = [];
  private readonly meterData = new Float32Array(256);

  /**
   * `stems`: no master limiter (a stem goes through the master's level only), so a channel's stem
   * is what it adds to the mix before the master's own processing: stems then add up, as most DAWs
   * render them (cross-check finding 19). The master's effects are left out by the caller.
   */
  constructor(readonly ctx: BaseAudioContext, options: { stems?: boolean } = {}) {
    const masterLevel = ctx.createGain();
    masterLevel.gain.value = db(MASTER_DB);
    if (options.stems) masterLevel.connect(ctx.destination);
    else if (dspLoaded(ctx)) {
      // A look-ahead peak limiter: nothing past -1 dBFS, no makeup (effects cross-check change 2).
      const limiter = new AudioWorkletNode(ctx, "dawble-limiter", { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] });
      masterLevel.connect(limiter).connect(ctx.destination);
      // The master's loudness, live only (effects cross-check change 12).
      if (typeof AudioContext !== "undefined" && ctx instanceof AudioContext) {
        const meter = new AudioWorkletNode(ctx, "dawble-loudness", { numberOfInputs: 1, numberOfOutputs: 0, channelCount: 2, channelCountMode: "explicit" });
        meter.port.onmessage = (e: MessageEvent<Loudness>) => (this.loudnessNow = e.data);
        limiter.connect(meter);
        this.loudnessMeter = meter;
      }
    } else {
      // Fallback (no AudioWorklet): the browser's compressor, which is not a ceiling.
      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -6;
      limiter.knee.value = 3;
      limiter.ratio.value = 12;
      limiter.attack.value = 0.003;
      limiter.release.value = 0.2;
      masterLevel.connect(limiter).connect(ctx.destination);
    }
    // Live meters that see every sample (change 3); exports need none.
    const workletMeters = dspLoaded(ctx) && typeof AudioContext !== "undefined" && ctx instanceof AudioContext;
    for (let n = 0; n <= INSERTS; n++) {
      const t: Track = {
        input: ctx.createGain(),
        fader: ctx.createGain(),
        width: makeWidth(ctx),
        pan: ctx.createStereoPanner(),
        mute: ctx.createGain(),
        meters: [ctx.createAnalyser(), ctx.createAnalyser()],
        effects: Array(FX_SLOTS).fill(null),
        sends: new Map(),
        sendLevels: new Map(),
      };
      t.meters.forEach((m) => (m.fftSize = 256));
      t.input.connect(t.fader);
      t.fader.connect(t.width.input);
      t.width.output.connect(t.pan).connect(t.mute);
      if (workletMeters) {
        const meter = new AudioWorkletNode(ctx, "dawble-meter", { numberOfInputs: 1, numberOfOutputs: 0, channelCount: 2, channelCountMode: "explicit" });
        const level: TrackLevel = { latest: [0, 0, 0, 0], fresh: false, shown: [0, 0, 0, 0] };
        meter.port.onmessage = (e: MessageEvent<Level>) => {
          // The loudest report since the meters were last read.
          level.latest = level.fresh ? (level.latest.map((v, i) => Math.max(v, e.data[i] ?? 0)) as Level) : e.data;
          level.fresh = true;
        };
        t.mute.connect(meter);
        t.level = level;
      } else {
        // The output is stereo (the panner makes two channels), so the splitter sees both sides.
        const sides = ctx.createChannelSplitter(2);
        t.mute.connect(sides);
        sides.connect(t.meters[0], 0);
        sides.connect(t.meters[1], 1);
      }
      this.tracks.push(t);
    }
    this.tracks[0]!.mute.connect(masterLevel);
    for (let n = 1; n <= INSERTS; n++) this.tracks[n]!.mute.connect(this.tracks[0]!.input);
    this.audioInput = this.tracks[0]!.input;
    this.noise = makeNoise(ctx);
  }

  /** The master's level node, for things that bypass the mixer tracks (previews). */
  get master(): AudioNode {
    return this.tracks[0]!.input;
  }

  private trackInput(n: number): AudioNode {
    return (this.tracks[n] ?? this.tracks[0]!).input;
  }

  /** A channel's strip, made on first use with its current settings, into its mixer track. */
  strip(c: ChannelInfo, muteGain: number): Strip {
    let strip = this.strips.get(c.ch);
    if (!strip) {
      const input = this.ctx.createGain();
      input.gain.value = muteGain;
      const vol = this.ctx.createGain();
      vol.gain.value = volumeGain(c);
      const pan = this.ctx.createStereoPanner();
      pan.pan.value = c.pan / 100;
      input.connect(vol).connect(pan).connect(this.trackInput(c.out));
      strip = { input, vol, pan, out: c.out };
      this.strips.set(c.ch, strip);
    }
    return strip;
  }

  /** Volume and pan glide to a channel's new settings; a new mixer track reconnects it. */
  updateChannel(c: ChannelInfo, at: number) {
    const strip = this.strips.get(c.ch);
    if (!strip) return;
    strip.vol.gain.setTargetAtTime(volumeGain(c), at, 0.01);
    strip.pan.pan.setTargetAtTime(c.pan / 100, at, 0.01);
    if (strip.out !== c.out) {
      strip.pan.disconnect();
      strip.pan.connect(this.trackInput(c.out));
      strip.out = c.out;
    }
  }

  /** Channel mute and solo, for every strip made so far. */
  setMutes(muteGain: (ch: ChannelIndex) => number, at: number) {
    this.strips.forEach((s, ch) => s.input.gain.setTargetAtTime(muteGain(ch), at, 0.01));
  }

  /**
   * The shared mixer settings: faders, pans, effect chains (rebuilt only where a slot changed),
   * effect parameters, and sends. `bpm` sets tempo-synced delays.
   */
  applyMixer(settings: readonly MixerTrack[], bpm: number, at: number) {
    for (const s of settings) {
      const t = this.tracks[s.n];
      if (!t) continue;
      glide(t.fader.gain, faderGain(s.vol), at, 0.01);
      glide(t.pan.pan, s.pan / 100, at, 0.01);
      const g = widthGains(s.sep);
      for (const n of t.width.same) glide(n.gain, g.same, at, 0.01);
      for (const n of t.width.cross) glide(n.gain, g.cross, at, 0.01);
      const changed = s.effects.some((e, i) => (e?.device ?? null) !== (t.effects[i]?.device ?? null) || (e?.off === true) !== (t.effects[i]?.off === true));
      if (changed) this.rebuildChain(t, s);
      s.effects.forEach((e, i) => e && t.effects[i]?.inst.set(paramReader(e.device, e.params), bpm, at));
      for (let to = s.n + 1; to <= INSERTS; to++) {
        const level = s.sends[to] ?? 0;
        let send = t.sends.get(to);
        if (!send && level > 0) {
          send = this.ctx.createGain();
          send.gain.value = 0;
          t.mute.connect(send).connect(this.tracks[to]!.input);
          t.sends.set(to, send);
        }
        if (send) glide(send.gain, faderGain(level), at, 0.01);
        t.sendLevels.set(to, level);
      }
    }
    // Sends may have changed: a soloed track's destinations must stay audible.
    if (this.mutes) this.setTrackMutes(this.mutes.muted, this.mutes.solo, at);
  }

  /**
   * Reconnects a track's effect chain after a slot changed. Only the slots whose effect changed
   * get a new instance; the others are kept, so their tails (a reverb ringing) carry on instead of
   * stopping on both screens whenever any slot changes (effects cross-check change 4).
   */
  private rebuildChain(t: Track, s: MixerTrack) {
    t.input.disconnect();
    const next = s.effects.map((e, i) => {
      if (!e) return null;
      const old = t.effects[i];
      if (old && old.device === e.device) return { ...old, off: e.off === true };
      return { device: e.device, off: e.off === true, inst: EFFECT_DEVICES[e.device as keyof typeof EFFECT_DEVICES].create(this.ctx) };
    });
    t.effects.forEach((e, i) => {
      if (!e) return;
      if (next[i]?.inst === e.inst) e.inst.output.disconnect();
      else e.inst.dispose();
    });
    t.effects = next;
    let at: AudioNode = t.input;
    for (const e of t.effects) {
      // A switched-off effect is passed by (its settings are still applied, ready for when it's back on).
      if (!e || e.off) continue;
      at.connect(e.inst.input);
      at = e.inst.output;
    }
    at.connect(t.fader);
  }

  /**
   * Automation: moves a target toward `value` in its own units (volume %, pan, an effect's
   * parameter). A channel that hasn't played yet has no strip: nothing to move until it does.
   */
  automate(t: AutoTarget, value: number, at: number, mode: AutoMode, channel?: ChannelInfo | null) {
    if (t.kind === "channel") {
      const strip = this.strips.get(t.ch);
      if (!strip || !channel) return;
      if (t.field === "vol") moveParam(strip.vol.gain, volumeGain({ ...channel, vol: value }), at, mode);
      else moveParam(strip.pan.pan, value / 100, at, mode);
      return;
    }
    const track = this.tracks[t.n];
    if (!track) return;
    if (t.kind === "mixer") {
      if (t.field === "vol") moveParam(track.fader.gain, faderGain(value), at, mode);
      else moveParam(track.pan.pan, value / 100, at, mode);
      return;
    }
    track.effects[t.slot]?.inst.automate?.(t.param, value, at, mode);
  }

  /** The device in a mixer track's slot right now (what an effect target moves). */
  effectIn(n: number, slot: number): string | null {
    return this.tracks[n]?.effects[slot]?.device ?? null;
  }
  /** What the effect in a slot is doing right now (only the compressor reports), or null. */
  effectMeter(n: number, slot: number): { inDb: number; reductionDb: number } | null {
    return this.tracks[n]?.effects[slot]?.inst.meter?.() ?? null;
  }

  /** An effect's output spectrum now (only the EQ reports), or null. */
  effectSpectrum(n: number, slot: number): { db: Float32Array; rate: number } | null {
    return this.tracks[n]?.effects[slot]?.inst.spectrum?.() ?? null;
  }


  /** The master's loudness, as last reported (live, with DAWble's processors loaded), or null. */
  loudnessNow: Loudness | null = null;
  private loudnessMeter: AudioWorkletNode | null = null;
  /** Starts the integrated loudness and the peak again. */
  resetLoudness() {
    this.loudnessMeter?.port.postMessage("reset");
    this.loudnessNow = null;
  }

  private mutes: { muted: ReadonlySet<number>; solo: number | null } | null = null;

  /**
   * Mixer track mute and solo (local, like channels'). Solo keeps the master and every track the
   * soloed one sends to, directly or through others, so its reverb bus stays audible (effects
   * cross-check change 6; solo used to silence it).
   */
  setTrackMutes(muted: ReadonlySet<number>, solo: number | null, at: number) {
    this.mutes = { muted, solo };
    const kept = new Set<number>(solo === null ? [] : [solo]);
    for (let n = solo ?? INSERTS + 1; n <= INSERTS; n++)
      if (kept.has(n)) for (const [to, level] of this.tracks[n]!.sendLevels) if (level > 0) kept.add(to);
    this.tracks.forEach((t, n) => glide(t.mute.gain, muted.has(n) || (solo !== null && n !== 0 && !kept.has(n)) ? 0 : 1, at, 0.01));
  }

  /** Each mixer track's level now, for meters: peak left and right, then RMS left and right (0–1+). */
  levels(): Level[] {
    const peak = (m: AnalyserNode) => {
      m.getFloatTimeDomainData(this.meterData);
      let p = 0;
      for (const v of this.meterData) p = Math.max(p, Math.abs(v));
      return p;
    };
    return this.tracks.map((t): Level => {
      const l = t.level;
      if (!l) {
        const [pl, pr] = [peak(t.meters[0]), peak(t.meters[1])];
        return [pl, pr, pl * 0.7, pr * 0.7];
      }
      // Every sample since the last read; between reports, the last shown level.
      if (l.fresh) {
        l.shown = l.latest;
        l.fresh = false;
      }
      return l.shown;
    });
  }

}

/** How long effects may ring on after the music (reverbs), in seconds. */
export function mixerTail(settings: readonly MixerTrack[], bpm = 120): number {
  let tail = 0;
  for (const s of settings) for (const e of s.effects) if (e) tail = Math.max(tail, tailOf(e.device, paramReader(e.device, e.params), bpm));
  return Math.min(20, tail);
}
