/**
 * Offline rendering, faster than real time: WAV export now, stems and freeze later. It builds
 * its own mixer and books notes through the same `bookNote` as live playback.
 */
import type { ChannelIndex, ChannelInfo, MixerTrack } from "../../shared/schema";
import type { Program } from "./program";
import { occurrencesIn, ticksPerSecond } from "./timeline";
import { bookAudio, bookNote, prepareAudioClip } from "./booking";
import { Mixer, mixerTail } from "./mixer";
import { renderAutomation } from "./automation";
import type { VoiceHandle } from "./devices";
import { loadDsp } from "./dsp/load";

export const RENDER_RATE = 44100;
/** Silence kept after the last loop so tails ring out. */
export const TAIL_S = 1;
/**
 * Rendered after the end so instruments ring out (Keys release up to 3 s, Synth up to 5 s); the
 * silence after the last sound is then trimmed (cross-check finding 20: exports cut long releases).
 */
export const RING_OUT_S = 6;
/** Below this (-90 dB) a trailing sample counts as silence. */
const SILENT = 10 ** (-90 / 20);

/**
 * One pass of a program (a pattern loop, or the whole song) plus a tail, in stereo, with the
 * given channels and mute/solo.
 */
export async function renderProgram(
  program: Program,
  bpm: number,
  channel: (ch: ChannelIndex) => ChannelInfo | null,
  muteGain: (ch: ChannelIndex) => number,
  sample: (id: string) => AudioBuffer | null = () => null,
  mix: { tracks: readonly MixerTrack[]; muted: ReadonlySet<number>; solo: number | null } = { tracks: [], muted: new Set(), solo: null },
  /** Audio clips too (off for a channel's stem). */
  withAudio = true,
  /** A stem: no master limiter or master effects (they'd make stems not add up). */
  stem = false,
  /** Samples a second: 44.1 kHz by default, or 48 kHz (the export settings; finding 24). */
  rate = RENDER_RATE,
): Promise<AudioBuffer> {
  const loop = program.loopTicks;
  const tps = ticksPerSecond(bpm);
  // Reverbs, delays and long releases ring on: render enough, then trim the silence after them.
  const seconds = loop / tps + Math.max(TAIL_S, RING_OUT_S, mixerTail(mix.tracks, bpm));
  const ctx = new OfflineAudioContext(2, Math.ceil(seconds * rate), rate);
  await loadDsp(ctx);
  const mixer = new Mixer(ctx, { stems: stem });
  mixer.applyMixer(mix.tracks, bpm, 0);
  mixer.setTrackMutes(mix.muted, mix.solo, 0);
  // Every voice on each channel, as live playback keeps (Cut itself fades all that still sound;
  // remembering only the last let a chord ring on in exports: cross-check finding 18).
  const voices = new Map<ChannelIndex, VoiceHandle[]>();
  const booking = {
    mixer,
    channel,
    muteGain,
    sample,
    sounding: (ch: ChannelIndex, when: number) => {
      const list = (voices.get(ch) ?? []).filter((v) => v.end > when);
      voices.set(ch, list);
      return list;
    },
  };
  for (const occ of occurrencesIn(program.notes, loop, 0, loop, program.swing, program.start ?? 0)) {
    const voice = bookNote(booking, occ.note, occ.absTick / tps, occ.lenTicks / tps);
    if (voice) voices.set(occ.note.ch, [...(voices.get(occ.note.ch) ?? []), voice]);
  }
  const audioClips = withAudio ? program.audio.filter((ev) => ev.tick < loop) : [];
  const prepared = await Promise.all(audioClips.map((ev) => prepareAudioClip(booking, ev, bpm)));
  for (const [i, ev] of audioClips.entries()) {
    bookAudio(booking, ev, ev.tick / tps, (ev.skip ?? 0) / tps, Math.min(ev.len, loop - ev.tick) / tps, bpm, prepared[i]);
  }
  // Channel strips exist once their first voice is booked.
  renderAutomation(program.automation, loop, tps, mixer, channel);
  return trimSilence(await ctx.startRendering(), Math.ceil((loop / tps) * rate));
}

/** The audio up to just after its last sound above -90 dB (never shorter than `minFrames`). */
export function trimSilence(audio: AudioBuffer, minFrames: number): AudioBuffer {
  let last = 0;
  for (let c = 0; c < audio.numberOfChannels; c++) {
    const data = audio.getChannelData(c);
    for (let i = data.length - 1; i > last; i--)
      if (Math.abs(data[i]!) > SILENT) {
        last = i;
        break;
      }
  }
  // A little room after the last sound, so the file doesn't end on a sample's edge.
  const length = Math.min(audio.length, Math.max(minFrames, last + 1 + Math.round(0.05 * audio.sampleRate)));
  if (length >= audio.length) return audio;
  const out = new AudioBuffer({ length, numberOfChannels: audio.numberOfChannels, sampleRate: audio.sampleRate });
  for (let c = 0; c < audio.numberOfChannels; c++) out.copyToChannel(audio.getChannelData(c).subarray(0, length), c);
  return out;
}
