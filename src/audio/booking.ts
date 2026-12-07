/**
 * Booking one note on a mixer: the one place a note becomes a voice, used by live playback
 * (engine.ts) and offline rendering (render.ts) alike, so both sound the same.
 */
import { fadeOut } from "./devices/voice";
import { clipSpeedAtTempo, PPQ, type ChannelIndex, type ChannelInfo, type Note } from "../../shared/schema";
import { channelParams, playNote, type VoiceHandle } from "./devices";
import type { Mixer } from "./mixer";
import type { AudioEvent } from "./program";
import { requestStretch } from "./stretch";

export interface BookingContext {
  readonly mixer: Mixer;
  /** The channel if it can play (known and not deleted), else null. */
  readonly channel: (ch: ChannelIndex) => ChannelInfo | null;
  /** Mute and solo, as a gain for a new strip. */
  readonly muteGain: (ch: ChannelIndex) => number;
  /** Voices on this channel that are sounding at `when` (Cut itself fades them). */
  readonly sounding: (ch: ChannelIndex, when: number) => Iterable<VoiceHandle>;
  /** A sample's decoded audio if it is loaded (the sampler never waits for one). */
  readonly sample: (id: string) => AudioBuffer | null;
}

/**
 * At most this many voices sound at once on one channel; a new note past it fades the oldest out
 * (FL's polyphony limit; openDAW uses a pool of 16). Fast arpeggios with a long release used to
 * pile up hundreds of voices until the audio crackled (cross-check finding 15).
 */
export const VOICE_CAP = 32;

/** The voices a new note takes over: the oldest, so that with it at most `cap` sound at once. */
export function voicesToSteal<V extends { readonly start: number }>(sounding: readonly V[], cap = VOICE_CAP): V[] {
  return sounding.length >= cap ? [...sounding].sort((x, y) => x.start - y.start).slice(0, sounding.length - cap + 1) : [];
}

/**
 * A slide note (FL's): no sound of its own. The channel's notes sounding when it starts bend to its
 * pitch over its length. Cancelling it (a rescan) takes the bend back.
 */
function slideNote(b: BookingContext, note: Note, when: number, dur: number): VoiceHandle {
  const target = note.pitch * 100 + (note.fine ?? 0);
  const undo = [...b.sounding(note.ch, when)]
    .filter((v) => v.start <= when && v.end > when && v.cents !== undefined)
    .map((v) => v.bend?.(target - v.cents!, when, dur));
  return {
    start: when,
    end: when + dur,
    cancel() {
      for (const u of undo) u?.();
    },
    fade() {},
  };
}

/** Starts `note` at `when` for `dur` seconds. Null when its channel can't play. */
export function bookNote(b: BookingContext, note: Note, when: number, dur: number): VoiceHandle | null {
  const c = b.channel(note.ch);
  if (!c) return null;
  if (note.slide) return slideNote(b, note, when, dur);
  const strip = b.mixer.strip(c, b.muteGain(note.ch));
  const param = channelParams(c);
  // A porta note glides from the previous note even when the channel's Glide is off.
  const glide = (c.instrument === "bass" || c.instrument === "synth") && (param("glide") > 0 || note.porta === true);
  const samplerMono = c.instrument === "sampler" && param("voice") === 1;
  const mono = c.cut || glide || samplerMono;
  const previous = mono ? [...b.sounding(note.ch, when)].filter((v) =>
    (v.start < when || (samplerMono && v.start === when)) && v.end > when,
  ) : [];
  let pitch: number | undefined;
  let latest = -Infinity;
  if (glide) {
    for (const v of previous) {
      const candidate = v.glideFrom?.(when);
      if (candidate !== undefined && v.start >= latest) {
        pitch = candidate;
        latest = v.start;
      }
    }
  }
  const sample = c.sample ? b.sample(c.sample) : null;
  // The note's own pan (FL's note pan), through a panner of its own.
  const ctx = b.mixer.ctx;
  let out: AudioNode = strip.input;
  let panner: StereoPannerNode | null = null;
  if (note.pan) {
    panner = ctx.createStereoPanner();
    panner.pan.value = note.pan / 100;
    panner.connect(strip.input);
    out = panner;
  }
  const played = playNote(ctx, out, c, note, when, dur, b.mixer.noise, pitch, sample);
  const voice: VoiceHandle = panner ? withPanner(ctx, played, panner) : played;
  Object.assign(voice, { cents: note.pitch * 100 + (note.fine ?? 0) });
  // Past the cap, the oldest voices still sounding make room (faded, not cut off).
  const others = [...b.sounding(note.ch, when)].filter((v) => v.start <= when && v.end > when && !previous.includes(v));
  const stolen = voicesToSteal(others);
  if ((!previous.length && !stolen.length) || voice.end <= when) return voice;
  const releases = [...previous, ...stolen].map((v) => v.cut?.(when));
  return {
    ...voice,
    cancel() {
      for (const release of releases) release?.();
      voice.cancel();
    },
  };
}

/** A voice with a panner of its own: the panner is let go once the voice has ended or is cancelled. */
function withPanner(ctx: BaseAudioContext, voice: VoiceHandle, panner: StereoPannerNode): VoiceHandle {
  const offline = typeof OfflineAudioContext !== "undefined" && ctx instanceof OfflineAudioContext;
  if (!offline) setTimeout(() => panner.disconnect(), Math.max(0, voice.end - ctx.currentTime + 1) * 1000);
  return {
    ...voice,
    cancel() {
      voice.cancel();
      panner.disconnect();
    },
  };
}

/** Edges of an audio clip ramp over this long, so a cut mid-waveform doesn't click. */
const DECLICK_S = 0.005;

type AudioBookingContext = Pick<BookingContext, "mixer" | "channel" | "muteGain" | "sample">;

function audioClipSource(booking: AudioBookingContext, ev: AudioEvent) {
  const channel = ev.channel === undefined ? null : booking.channel(ev.channel);
  if (ev.channel !== undefined && (!channel?.audioClip || !channel.sample)) return null;
  const buffer = booking.sample(channel?.sample ?? ev.sample);
  return buffer ? { buffer, channel } : null;
}

/** Prepares the range the clip uses. Playback can join it part way through. */
export function prepareAudioClip(booking: AudioBookingContext, ev: AudioEvent, bpm: number): Promise<AudioBuffer> | undefined {
  if (ev.stretchMode !== "stretch") return;
  const speed = clipSpeedAtTempo(ev, bpm);
  if (Math.abs(speed - 1) < 1e-6) return;
  const source = audioClipSource(booking, ev);
  return source ? requestStretch(source.buffer, ev.offset, ev.len * 60 / (bpm * PPQ), speed)?.promise : undefined;
}

/**
 * Starts an audio clip at `when`, `into` seconds after the clip's own start (playback started
 * or jumped inside it), for at most `dur` seconds (the rest of the clip). It plays the file at
 * its own speed and stops at the end of the file. Fades and gain come from the clip.
 */
export function bookAudio(
  booking: AudioBookingContext,
  ev: AudioEvent, when: number, into: number, dur: number, bpm: number, prepared?: AudioBuffer,
): VoiceHandle | null {
  const { mixer } = booking;
  const source = audioClipSource(booking, ev);
  if (!source) return null;
  const { channel } = source;
  let buffer = source.buffer;
  let rate = clipSpeedAtTempo(ev, bpm);
  let offset = ev.offset;
  if (ev.stretchMode === "stretch" && Math.abs(rate - 1) >= 1e-6) {
    const stretched = prepared ?? requestStretch(buffer, offset, ev.len * 60 / (bpm * PPQ), rate)?.ready;
    if (!stretched) return null;
    buffer = stretched;
    rate = 1;
    offset = 0;
  }
  const ctx = mixer.ctx;
  const fileLeft = (buffer.duration - offset - into * rate) / rate;
  const length = Math.min(dur, fileLeft);
  if (length <= 0.002) return { start: when, end: when, cancel() {}, fade() {} };
  const end = when + length;
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  const amp = ctx.createGain();
  const g = amp.gain;
  const full = ev.gain;
  // Fade in (from the clip's start; joining mid-fade starts part way up), else a de-click ramp.
  g.setValueAtTime(0, when);
  if (ev.fadeIn > 0 && into < ev.fadeIn) {
    g.linearRampToValueAtTime(full * (into / ev.fadeIn) + 1e-4, when + DECLICK_S);
    g.linearRampToValueAtTime(full, when + (ev.fadeIn - into));
  } else g.linearRampToValueAtTime(full, when + DECLICK_S);
  // Fade out to the clip's end (or the file's, if that comes first), else a de-click ramp.
  const clipEnd = when + dur;
  const outStart = ev.fadeOut > 0 ? Math.max(when + DECLICK_S, clipEnd - ev.fadeOut) : end - DECLICK_S;
  if (outStart < end) {
    g.setValueAtTime(full, outStart);
    const atEnd = ev.fadeOut > 0 && clipEnd > end ? full * ((clipEnd - end) / ev.fadeOut) : 0;
    g.linearRampToValueAtTime(atEnd, end);
  }
  src.playbackRate.value = rate;
  // A fader after the clip's own gain (fades and gain), touched only by a fade (finding 50).
  const fader = mixer.ctx.createGain();
  const input = channel ? mixer.strip(channel, booking.muteGain(channel.ch)).input : mixer.audioInput;
  src.connect(amp).connect(fader).connect(input);
  src.start(when, offset + into * rate);
  src.stop(end);
  let done = false;
  const cleanup = () => {
    if (done) return;
    done = true;
    src.disconnect();
    amp.disconnect();
    fader.disconnect();
  };
  src.onended = cleanup;
  return {
    start: when,
    end,
    cancel() {
      try {
        src.stop(0);
      } catch {
        /* already stopped */
      }
      cleanup();
    },
    fade(at: number) {
      fadeOut(fader, at);
      try {
        src.stop(at + 0.04);
      } catch {
        /* already stopped */
      }
    },
  };
}
