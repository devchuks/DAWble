/**
 * The starter kit: one-shot samples rendered from DAWble's own instruments, so they are free to
 * use and share. Made in the browser the first time the sound browser lists them (a few hundred
 * milliseconds), then dragged like any file; a sound used in a project becomes a normal sample.
 */
import { DEFAULT_TUNING, makeNoise } from "../audio/devices/voice";
import { INSTRUMENT_DEVICES } from "../audio/devices";
import { paramSpec, readParam, type Instrument } from "../../shared/devices";
import { encodeWav } from "../audio/wav";
import { ROOT_PITCH } from "../../shared/schema";

interface KitSound {
  readonly name: string;
  readonly instrument: Exclude<Instrument, "sampler">;
  readonly params?: Readonly<Record<string, number>>;
  readonly pitch?: number;
  /** Note length in seconds (held sounds). */
  readonly hold?: number;
  readonly seconds: number;
}

const KIT: readonly KitSound[] = [
  { name: "Kick.wav", instrument: "kick", seconds: 0.5 },
  { name: "Kick long.wav", instrument: "kick", params: { decay: 900, pitch: 130 }, seconds: 1 },
  { name: "Kick punch.wav", instrument: "kick", params: { decay: 250, pitch: 220, click: 70 }, seconds: 0.35 },
  { name: "Clap.wav", instrument: "clap", seconds: 0.3 },
  { name: "Snare.wav", instrument: "clap", params: { tone: 3200, decay: 160 }, seconds: 0.25 },
  { name: "Hat closed.wav", instrument: "hat", seconds: 0.1 },
  { name: "Hat open.wav", instrument: "hat", params: { decay: 350, tone: 6000 }, seconds: 0.45 },
  { name: "808.wav", instrument: "bass", hold: 1.2, seconds: 1.5 },
  { name: "808 dirty.wav", instrument: "bass", params: { drive: 90, decay: 900 }, hold: 1.2, seconds: 1.5 },
  { name: "Keys C5.wav", instrument: "keys", hold: 0.8, seconds: 1.6 },
  // From the instruments added on 30 Nov 2026.
  { name: "Tight snare.wav", instrument: "snare", seconds: 0.35 },
  { name: "Rim.wav", instrument: "rim", seconds: 0.15 },
  { name: "Tom low.wav", instrument: "tom", params: { pitch: 90 }, seconds: 0.6 },
  { name: "Tom high.wav", instrument: "tom", params: { pitch: 170 }, seconds: 0.5 },
  { name: "Shaker.wav", instrument: "shaker", seconds: 0.2 },
  { name: "Crash.wav", instrument: "crash", seconds: 2.4 },
  { name: "EP C5.wav", instrument: "fm", hold: 0.8, seconds: 2 },
  { name: "Organ C5.wav", instrument: "organ", hold: 0.8, seconds: 1.2 },
  { name: "Pluck C5.wav", instrument: "pluck", hold: 1, seconds: 2 },
  { name: "Pad C5.wav", instrument: "pad", hold: 1.6, seconds: 3.2 },
];

const RATE = 44100;

async function render(s: KitSound): Promise<File> {
  const ctx = new OfflineAudioContext(2, Math.ceil(s.seconds * RATE), RATE);
  const param = (id: string) => {
    const spec = paramSpec(s.instrument, id);
    return spec ? readParam(spec, s.params?.[id]) : 0;
  };
  INSTRUMENT_DEVICES[s.instrument].play({
    ctx,
    out: ctx.destination,
    note: { ch: 0, tick: 0, len: 960, pitch: s.pitch ?? ROOT_PITCH, vel: 112 },
    when: 0,
    dur: s.hold ?? 0.2,
    tune: DEFAULT_TUNING,
    param,
    noise: makeNoise(ctx),
    previousPitch: undefined,
    sample: null,
  });
  const wav = encodeWav(await ctx.startRendering());
  return new File([wav], s.name, { type: "audio/wav" });
}

/** The kit's folders in the sound browser, by instrument. */
const GROUPS: Readonly<Record<KitSound["instrument"], string>> = {
  kick: "Kicks",
  clap: "Claps and snares",
  hat: "Hats",
  bass: "808s",
  keys: "Keys",
  synth: "Synths",
  fm: "Keys",
  organ: "Keys",
  pluck: "Plucks",
  pad: "Pads",
  snare: "Claps and snares",
  ohat: "Hats",
  tom: "Percussion",
  rim: "Percussion",
  shaker: "Percussion",
  crash: "Cymbals",
};
/** The folder a kit file belongs in ("Kicks"), from its name. */
export const kitGroup = (fileName: string) => {
  const s = KIT.find((k) => k.name === fileName);
  return s ? GROUPS[s.instrument] : "Other";
};
/** The instrument a kit file was made with, for its colour in the browser. */
export const kitInstrument = (fileName: string) => KIT.find((k) => k.name === fileName)?.instrument ?? null;

let made: Promise<File[]> | null = null;
/** The kit's files, made once per page. */
export const starterKit = () => (made ??= Promise.all(KIT.map(render)));
