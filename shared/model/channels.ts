/** `channels`: one key per channel and field, `"{ch}.{field}"` (fields in `specs.ts`). */
import * as Y from "yjs";
import { BIN_MS, BUILTIN_CHANNELS, MAX_STORED_CHANNELS, channelKey, isAudioClip, isAutoClip, isBuiltinChannel } from "../schema";
import { parseAutoTarget } from "../automation";
import { parseChannelKey, parseChannelParamKey, readChannels, readClip, readNote } from "../sanitize";
import { paramSpec } from "../devices";
import { repairValue, type FieldSpec } from "./fields";
import { CHANNEL_FIELD_SPECS } from "./specs";
import { applyRepair, type RootSpec } from "./root";
import { notesOf } from "./patterns";

/** Ids of every channel that exists, live or binned (built-ins always exist). */
export const existingChannels = (map: Y.Map<unknown>) => new Set(readChannels(map.entries()).map((c) => c.ch));

const keyChannel = (key: string) => {
  const parsed = parseChannelKey(key) ?? parseChannelParamKey(key);
  return parsed ? String(parsed[0]) : null;
};

/** A device parameter as a field: a number in its range, clamped when bad. */
const paramField = (device: string, param: string): FieldSpec => {
  const p = paramSpec(device, param)!;
  return { type: "real", min: p.min, max: p.max, def: p.def, step: p.step };
};

export const channelsRoot: RootSpec = {
  name: "channels",
  observe: "flat",
  // A missing key means the default (or, for `del`, "not deleted"), so undo may delete any.
  undoMayDelete: () => true,
  read: (map) => ({ channels: readChannels(map.entries()) }),
  // An added channel is created by its `inst` key. Built-ins exist without one, so setting a
  // built-in's instrument for the first time is an ordinary field change.
  creation: {
    createdBy: (key) => {
      const parsed = parseChannelKey(key);
      return parsed && parsed[1] === "inst" && !isBuiltinChannel(parsed[0]) ? String(parsed[0]) : null;
    },
    ownerOf: keyChannel,
    bin(map, id, now) {
      const live = readChannels(map.entries()).filter((c) => c.deleted === null);
      if (live.length <= 1 || !live.some((c) => String(c.ch) === id)) return false;
      map.set(channelKey(Number(id), "del"), now);
      return true;
    },
    unbin(map, id) {
      const key = channelKey(Number(id), "del");
      if (!map.has(key)) return false;
      map.delete(key);
      return true;
    },
  },
  repair(map, { doc, now, fix }) {
    const ids = new Set(BUILTIN_CHANNELS.map((_, i) => i));
    for (const [key, value] of [...map.entries()]) {
      const parsed = parseChannelKey(key);
      const param = parsed ? null : parseChannelParamKey(key);
      if (!parsed && !param) {
        map.delete(key);
        fix(`channels.${key} removed`);
        continue;
      }
      const ch = parsed ? parsed[0] : param![0];
      const spec = parsed ? CHANNEL_FIELD_SPECS[parsed[1]] : paramField(param![1], param![2]);
      applyRepair(map, key, repairValue(spec, value), fix, `channels.${key}`);
      if (map.has(key)) ids.add(ch);
    }
    const expired = (ch: number) => {
      const deleted = map.get(channelKey(ch, "del"));
      return typeof deleted === "number" && deleted <= now - BIN_MS;
    };
    if (ids.size <= MAX_STORED_CHANNELS && ![...ids].some(expired)) return;
    const used = new Set(BUILTIN_CHANNELS.map((_, i) => i));
    for (const pattern of doc.getMap("patterns").values()) {
      if (!(pattern instanceof Y.Map)) continue;
      for (const raw of notesOf(pattern)?.values() ?? []) {
        const note = readNote(raw);
        if (note) used.add(note.ch);
      }
    }
    for (const raw of doc.getMap("clips").values()) {
      const clip = readClip(raw);
      if (clip && isAudioClip(clip) && clip.channel !== undefined) used.add(clip.channel);
      const target = clip && isAutoClip(clip) ? parseAutoTarget(clip.auto) : null;
      if (target?.kind === "channel") used.add(target.ch);
    }
    const spare = [...ids].filter((ch) => !used.has(ch) && !expired(ch)).sort((a, b) =>
      Number(map.has(channelKey(a, "del"))) - Number(map.has(channelKey(b, "del"))) || a - b,
    );
    const keep = new Set([...used, ...spare.slice(0, Math.max(0, MAX_STORED_CHANNELS - [...ids].filter((ch) => used.has(ch)).length))]);
    for (const key of [...map.keys()]) {
      if (keep.has(Number(keyChannel(key)))) continue;
      map.delete(key);
      fix(`channels.${key} archived or over the limit removed`);
    }
  },
};
