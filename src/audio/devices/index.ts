/**
 * The audio half of the device registry (the descriptions are in `shared/devices.ts`). Adding
 * an instrument: describe it there, write its file here, add it to this list; a test checks
 * both lists match.
 */
import type { ChannelInfo, Note } from "../../../shared/schema";
import { deviceSpec, paramSpec, readParam, type Instrument } from "../../../shared/devices";
import { kick } from "./kick";
import { clap } from "./clap";
import { hat } from "./hat";
import { bass } from "./bass";
import { keys } from "./keys";
import { sampler } from "./sampler";
import { synth } from "./synth";
import { fm } from "./fm";
import { pluck } from "./pluck";
import { pad } from "./pad";
import { organ } from "./organ";
import { crash, openHat, rim, shaker, snare, tom } from "./drums";
import type { InstrumentDevice, VoiceHandle } from "./voice";

export const INSTRUMENT_DEVICES: Readonly<Record<Instrument, InstrumentDevice>> = {
  kick,
  clap,
  hat,
  bass,
  keys,
  synth,
  sampler,
  fm,
  pluck,
  pad,
  organ,
  snare,
  ohat: openHat,
  tom,
  rim,
  shaker,
  crash,
};

export { makeNoise, type VoiceHandle } from "./voice";

/** A channel's mix level for its instrument, in dB (volume 100 % plays at this level). */
export const instrumentLevel = (c: ChannelInfo) => deviceSpec(c.instrument)?.level ?? 0;

/** A parameter reader for a device on a channel: the stored value, or the default. */
export function channelParams(c: ChannelInfo, device: string = c.instrument): (id: string) => number {
  const stored = c.params[device];
  return (id) => {
    const spec = paramSpec(device, id);
    return spec ? readParam(spec, stored?.[id]) : 0;
  };
}

/** Starts one note on a channel's instrument. */
/** A portamento note on a channel whose Glide is 0 glides this long (FL's default porta time is short). */
export const PORTA_MS = 100;

export function playNote(
  ctx: BaseAudioContext,
  out: AudioNode,
  c: ChannelInfo,
  note: Note,
  when: number,
  dur: number,
  noise: AudioBuffer,
  previousPitch: number | undefined,
  sample: AudioBuffer | null = null,
): VoiceHandle {
  const base = channelParams(c);
  // A porta note glides even when the channel's Glide is off; its fine pitch adds to the channel's.
  const param = note.porta ? (id: string) => (id === "glide" ? Math.max(PORTA_MS, base(id)) : base(id)) : base;
  const tune = note.fine ? { root: c.root, fine: c.fine + note.fine } : c;
  return INSTRUMENT_DEVICES[c.instrument].play({ ctx, out, note, when, dur, tune, param, noise, previousPitch, sample });
}
