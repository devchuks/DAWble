/** Channels: settings, add, rename, colour, instrument, order, delete and restore. One transaction, one undo step each (see `../commands.ts`). */
import {
  CHANNEL_COLORS,
  INSTRUMENTS,
  MAX_LIVE_CHANNELS,
  MAX_STORED_CHANNELS,
  isInstrument,
  isAudioClip,
  channelKey,
  channelParamKey,
  type ChannelField,
  type ChannelIndex,
  type ChannelSettings,
  type Instrument,
} from "../schema";
import {
  cleanChannelName,
  readChannelField,
  readChannels,
  readClip,
} from "../sanitize";
import { getChannels, getClips } from "../doc";
import { paramSpec, readParam } from "../devices";
import type { CommandContext } from "./context";
import { CHANNEL_FIELD_NAMES } from "./types";

/** Writes a channel inside the caller's transaction. */
export function writeChannel(ctx: CommandContext, instrument: Instrument, after?: ChannelIndex): ChannelIndex | null {
  if (!isInstrument(instrument)) return null;
  const { doc, newChannelId, room } = ctx;
  const channels = getChannels(doc);
  const all = readChannels(channels.entries());
  const live = all.filter((channel) => channel.deleted === null);
  if (!room(live.length < MAX_LIVE_CHANNELS, `A project can have at most ${MAX_LIVE_CHANNELS} active channels`)) return null;
  if (!room(all.length < MAX_STORED_CHANNELS, `The project has ${MAX_STORED_CHANNELS} stored channels, including deleted channels`)) return null;
  let ch = newChannelId();
  while (all.some((channel) => channel.ch === ch)) ch = newChannelId();
  const at = after === undefined ? -1 : live.findIndex((channel) => channel.ch === after);
  const previous = at >= 0 ? live[at]!.order : live.at(-1)?.order ?? -1;
  const next = at >= 0 ? live[at + 1]?.order : undefined;
  const order = next === undefined ? Math.floor(previous) + 1 : (previous + next) / 2;
  const usedColors = new Set(live.map((channel) => channel.color));
  const color = [...Array(CHANNEL_COLORS).keys()].find((color) => !usedColors.has(color)) ?? live.length % CHANNEL_COLORS;
  channels.set(channelKey(ch, "inst"), instrument);
  channels.set(channelKey(ch, "name"), INSTRUMENTS.find((item) => item.id === instrument)!.name);
  channels.set(channelKey(ch, "order"), order);
  channels.set(channelKey(ch, "col"), color);
  return ch;
}

export function channelsCommands(ctx: CommandContext) {
  const { doc, now, transact, channelInfo, channelName } = ctx;

  return {
    /** Changes one or more settings of a channel: one edit (a knob drag commits once). */
    setChannel(ch: ChannelIndex, patch: Partial<ChannelSettings>) {
      const channels = getChannels(doc);
      const writes: [string, number][] = [];
      for (const [field, value] of Object.entries(patch) as [ChannelField, number][]) {
        const key = channelKey(ch, field);
        const next = readChannelField(field, value);
        if (readChannelField(field, channels.get(key)) !== next) writes.push([key, next]);
      }
      if (!writes.length) return;
      const fields = writes.map(([k]) => k.split(".")[1] as ChannelField);
      const what = fields.length === 1 ? CHANNEL_FIELD_NAMES[fields[0]!] : "settings";
      transact(`Change ${channelName(ch)} ${what}`, null, () => writes.forEach(([k, v]) => channels.set(k, v)));
    },

    /**
     * Sets device parameters on a channel (`device` is usually its instrument): one edit, so a
     * knob drag commits once. Values are rounded and clamped; unknown parameters are ignored.
     */
    setChannelParams(ch: ChannelIndex, device: string, values: Readonly<Record<string, number>>) {
      if (!channelInfo(ch)) return;
      const channels = getChannels(doc);
      const writes: [string, number, string][] = [];
      for (const [id, value] of Object.entries(values)) {
        const spec = paramSpec(device, id);
        if (!spec) continue;
        const key = channelParamKey(ch, device, id);
        const next = readParam(spec, value);
        if (readParam(spec, channels.get(key)) !== next) writes.push([key, next, spec.name]);
      }
      if (!writes.length) return;
      const what = writes.length === 1 ? writes[0]![2].toLowerCase() : "settings";
      transact(`Change ${channelName(ch)} ${what}`, null, () => writes.forEach(([k, v]) => channels.set(k, v)));
    },

    /**
     * Adds a channel with this instrument at the end of the Sequencer (or after `after`), named
     * after the instrument. Returns its id, or null if the project is at a channel limit.
     */
    addChannel(
      instrument: Instrument,
      after?: ChannelIndex,
      /** More writes for the new channel, in the same transaction (a sampler's sample). */
      write?: (ch: ChannelIndex) => void,
      label = "Add channel",
    ): ChannelIndex | null {
      let ch: ChannelIndex | null = null;
      transact(label, null, () => {
        ch = writeChannel(ctx, instrument, after);
        if (ch !== null) write?.(ch);
      });
      return ch;
    },

    renameChannel(ch: ChannelIndex, name: string) {
      const info = channelInfo(ch);
      const next = cleanChannelName(name);
      if (!info || !next || next === info.name) return;
      transact("Rename channel", null, () => getChannels(doc).set(channelKey(ch, "name"), next));
    },

    setChannelColor(ch: ChannelIndex, color: number) {
      const info = channelInfo(ch);
      if (!info || !Number.isInteger(color) || color < 0 || color >= CHANNEL_COLORS || info.color === color) return;
      transact(`Change ${info.name} colour`, null, () => getChannels(doc).set(channelKey(ch, "col"), color));
    },

    setChannelInstrument(ch: ChannelIndex, instrument: Instrument) {
      const info = channelInfo(ch);
      if (!info || info.audioClip || !isInstrument(instrument) || info.instrument === instrument) return;
      transact(`Change ${info.name} instrument`, null, () => getChannels(doc).set(channelKey(ch, "inst"), instrument));
    },

    /** Moves a channel up (-1) or down (+1) among the channels on screen. */
    moveChannel(ch: ChannelIndex, direction: -1 | 1) {
      const live = readChannels(getChannels(doc).entries()).filter((c) => c.deleted === null);
      const i = live.findIndex((c) => c.ch === ch);
      const other = live[i + direction];
      if (i < 0 || !other) return;
      const me = live[i]!;
      const channels = getChannels(doc);
      // Swap places; if both had the same order (two partners' channels), make them distinct.
      const [a, b] = me.order === other.order ? [other.order + direction * 0.5, me.order] : [other.order, me.order];
      transact(`Move ${me.name} ${direction < 0 ? "up" : "down"}`, null, () => {
        channels.set(channelKey(ch, "order"), a);
        channels.set(channelKey(other.ch, "order"), b);
      });
    },

    /**
     * Deletes a channel the way patterns are deleted: it leaves the Sequencer and its notes stop
     * playing, but they're kept, so undo or Restore brings everything back (including notes your
     * partner added meanwhile). The last channel on screen can't be deleted.
     */
    deleteChannel(ch: ChannelIndex) {
      const live = readChannels(getChannels(doc).entries()).filter((c) => c.deleted === null);
      const info = live.find((c) => c.ch === ch);
      if (!info || live.length <= 1) return;
      transact(`Delete ${info.name}`, null, () => {
        getChannels(doc).set(channelKey(ch, "del"), now());
        if (info.audioClip) {
          const clips = getClips(doc);
          for (const [id, raw] of clips.entries()) {
            const clip = readClip(raw);
            if (clip && isAudioClip(clip) && clip.channel === ch) clips.delete(id);
          }
        }
      });
    },

    restoreChannel(ch: ChannelIndex) {
      const info = channelInfo(ch);
      if (!info || info.deleted === null) return;
      transact(`Restore ${info.name}`, null, () => getChannels(doc).delete(channelKey(ch, "del")));
    },
  };
}
