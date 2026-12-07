/** Samples: the project's sample list and sampler channels. One transaction, one undo step each (see `../commands.ts`). */
import { channelKey, isAudioClip, LENGTH_STEPS, MAX_CLIPS, MAX_LIVE_CHANNELS, MAX_NOTES_PER_PATTERN, MAX_SAMPLES, STEP_TICKS, type AudioClip, type ChannelIndex, type Instrument, type SampleInfo } from "../schema";
import { isSampleId } from "../audioFile";
import { cleanChannelName, makeNote, readChannels, readClip, readLengthSteps } from "../sanitize";
import { getChannels, getClips, getNotes, getPattern, getSamples } from "../doc";
import { isValidSampleInfo, readSampleInfo, sampleUses } from "../model/samples";
import type { CommandContext } from "./context";
import type { NoteInput } from "./types";
import { writeChannel } from "./channels";

export interface NewSample {
  readonly id: string;
  readonly info: SampleInfo;
}

/** A channel name from a file name: without its extension, at most 32 characters. */
export const nameFromFile = (name: string) => cleanChannelName(name.replace(/\.[a-z0-9]{2,4}$/i, "")) || "Sample";

export function samplesCommands(ctx: CommandContext, addChannel: (instrument: Instrument, after?: ChannelIndex, write?: (ch: ChannelIndex) => void, label?: string) => ChannelIndex | null) {
  const { doc, transact, channelInfo, newId, stamp, room } = ctx;

  /** Writes the sample's entry if the list doesn't have it. Call inside a transaction. */
  const list = (s: NewSample) => {
    const samples = getSamples(doc);
    if (!samples.has(s.id)) samples.set(s.id, stamp(s.info));
  };
  /** A sample not yet in the list fits only while the list has room. */
  const fits = (s: NewSample) =>
    getSamples(doc).has(s.id) || room(getSamples(doc).size < MAX_SAMPLES, `A project holds at most ${MAX_SAMPLES} samples`);
  const usable = (s: NewSample): NewSample | null => {
    if (!isSampleId(s.id)) return null;
    const info = isValidSampleInfo(s.info) ? s.info : readSampleInfo(s.info);
    return info && fits(s) ? { id: s.id, info } : null;
  };

  return {
    /** Places the dropped files and their Audio Clip channels as one edit. */
    placeAudioClips(inputs: readonly { sample: NewSample; placement: Omit<AudioClip, "sample" | "channel"> }[]): string[] {
      if (!inputs.length) return [];
      const clips = getClips(doc);
      if (!room(clips.size + inputs.length <= MAX_CLIPS, `A song holds at most ${MAX_CLIPS.toLocaleString("en-GB")} clips`)) return [];
      const channels = getChannels(doc);
      const linked = new Map<string, ChannelIndex>();
      for (const channel of readChannels(channels.entries())) {
        if (channel.audioClip && channel.deleted === null && channel.sample && !linked.has(channel.sample))
          linked.set(channel.sample, channel.ch);
      }
      const placed: string[] = [];
      transact(ctx.label("Place", "audio clip", inputs.length), null, () => {
        for (const { sample, placement } of inputs) {
          const source = usable(sample);
          if (!source) continue;
          const clip = readClip({ ...placement, sample: source.id });
          if (!clip || !isAudioClip(clip)) continue;
          let channel = linked.get(source.id);
          if (channel === undefined) {
            const ch = writeChannel(ctx, "sampler");
            if (ch === null) continue;
            channel = ch;
            channels.set(channelKey(ch, "ac"), 1);
            channels.set(channelKey(ch, "smp"), source.id);
            channels.set(channelKey(ch, "name"), nameFromFile(source.info.name));
            linked.set(source.id, ch);
          }
          list(source);
          const id = newId();
          clips.set(id, stamp({ ...clip, channel }));
          placed.push(id);
        }
      });
      return placed;
    },

    /** Adds a sample to the project's list (the sound browser's import). */
    addSample(sample: NewSample) {
      const s = usable(sample);
      if (!s || getSamples(doc).has(s.id)) return;
      transact(`Add ${s.info.name}`, null, () => list(s));
    },

    /** Removes a listed sound and its uses. A new use requires a fresh confirmation. */
    removeSample(id: string, confirmed?: { channels: number; clips: number }) {
      const samples = getSamples(doc);
      const sample = readSampleInfo(samples.get(id));
      if (!sample) return null;
      const used = sampleUses(doc, id);
      const usage = { channels: used.channels.length, clips: used.clips.length };
      if (usage.channels > (confirmed?.channels ?? 0) || usage.clips > (confirmed?.clips ?? 0)) {
        return { ...usage, removed: false };
      }
      transact(`Delete ${sample.name}`, null, () => {
        const channels = getChannels(doc);
        const clips = getClips(doc);
        used.channels.forEach((key) => channels.delete(key));
        used.clips.forEach((key) => clips.delete(key));
        samples.delete(id);
      });
      return { ...usage, removed: !samples.has(id) };
    },

    /**
     * Puts a sample on a channel (FL: drop a sample on a channel): the channel becomes a Sampler
     * playing it and takes the file's name. Null takes the sample off (the channel stays a Sampler).
     */
    setChannelSample(ch: ChannelIndex, sample: NewSample | null) {
      const info = channelInfo(ch);
      if (!info || info.deleted !== null) return;
      const channels = getChannels(doc);
      if (!sample) {
        if (info.audioClip || info.sample === null) return;
        transact(`Remove ${info.name} sample`, null, () => channels.delete(channelKey(ch, "smp")));
        return;
      }
      const s = usable(sample);
      if (!s || (info.sample === s.id && info.instrument === "sampler")) return;
      const name = nameFromFile(s.info.name);
      transact(`Load ${name} into ${info.name}`, null, () => {
        list(s);
        channels.set(channelKey(ch, "inst"), "sampler");
        channels.set(channelKey(ch, "smp"), s.id);
        if (info.name !== name) channels.set(channelKey(ch, "name"), name);
        if (info.audioClip) {
          const clips = getClips(doc);
          for (const [id, raw] of clips.entries()) {
            const clip = readClip(raw);
            if (clip && isAudioClip(clip) && clip.channel === ch) clips.set(id, { ...clip, sample: s.id });
          }
        }
      });
    },

    /**
     * MIDI import (FL: import a MIDI file into the Channel rack): each track becomes a Keys
     * channel named after it, with its notes in this pattern; the pattern grows to fit (up to 16
     * bars). Returns the new channels.
     */
    /**
     * A MIDI file's tracks as new channels with their notes in this pattern: one undo step, all or
     * nothing (cross-check finding 22: each track used to be its own step, and an import stopped
     * part-way at the channel limit). Drum tracks (MIDI channel 10) get a Sampler channel, ready
     * for a kit; the others Keys.
     */
    importTracks(
      patternId: string,
      tracks: readonly { name: string; drums?: boolean; notes: readonly Omit<NoteInput, "ch">[] }[],
      label = "Import MIDI",
    ): ChannelIndex[] {
      const pattern = getPattern(doc, patternId);
      const notes = pattern ? getNotes(pattern) : undefined;
      if (!pattern || !notes) return [];
      const adding = tracks.reduce((n, t) => n + t.notes.length, 0);
      if (!room(notes.size + adding <= MAX_NOTES_PER_PATTERN, `A pattern holds at most ${MAX_NOTES_PER_PATTERN.toLocaleString("en-GB")} notes: the file has ${adding.toLocaleString("en-GB")}`)) return [];
      const live = readChannels(getChannels(doc).entries()).filter((c) => c.deleted === null).length;
      if (!room(live + tracks.length <= MAX_LIVE_CHANNELS, `A project holds at most ${MAX_LIVE_CHANNELS} channels: the file needs ${tracks.length} more`)) return [];
      const end = Math.max(0, ...tracks.flatMap((t) => t.notes.map((n) => n.tick + n.len)));
      const steps = LENGTH_STEPS.find((s) => s * STEP_TICKS >= end) ?? LENGTH_STEPS[LENGTH_STEPS.length - 1]!;
      const made: ChannelIndex[] = [];
      transact(label, patternId, () => {
        for (const t of tracks) {
          const ch = addChannel(t.drums ? "sampler" : "keys", made.at(-1), (id) => {
            getChannels(doc).set(channelKey(id, "name"), cleanChannelName(t.name) || "MIDI");
            for (const n of t.notes) {
              const note = makeNote({ ...n, ch: id });
              if (note) notes.set(newId(), stamp(note));
            }
          });
          if (ch === null) break;
          made.push(ch);
        }
        if (readLengthSteps(pattern.get("lengthSteps")) < steps) pattern.set("lengthSteps", steps);
      });
      return made;
    },

    /** A new Sampler channel playing this sample, named after it (FL: drop a sample below the channels). */
    addSamplerChannel(sample: NewSample, after?: ChannelIndex): ChannelIndex | null {
      const s = usable(sample);
      if (!s) return null;
      const name = nameFromFile(s.info.name);
      return addChannel(
        "sampler",
        after,
        (ch) => {
          list(s);
          const channels = getChannels(doc);
          channels.set(channelKey(ch, "smp"), s.id);
          channels.set(channelKey(ch, "name"), name);
        },
        `Add ${name}`,
      );
    },
  };
}
