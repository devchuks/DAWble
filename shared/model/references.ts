/**
 * Every reference between roots and what repair does when its target is gone
 * (docs/03-data-model.md#references). Normal use never breaks one: channels and patterns are
 * binned, not erased, even by undo. These rules catch the rest (old data, a faulty client).
 */
import * as Y from "yjs";
import { readChannels, readClip, readNote } from "../sanitize";
import { isAudioClip, isAutoClip, isPatternClip } from "../schema";
import { parseAutoTarget } from "../automation";
import { existingChannels } from "./channels";
import type { ReferenceRule } from "./root";

const notesToChannel: ReferenceRule = {
  from: "notes.ch",
  to: "channels",
  kind: "mandatory",
  enforce({ doc, fix }) {
    const channels = existingChannels(doc.getMap("channels"));
    // Binned patterns too: they can be restored.
    for (const [patternId, pattern] of doc.getMap("patterns").entries()) {
      if (!(pattern instanceof Y.Map)) continue;
      const notes = pattern.get("notes");
      if (!(notes instanceof Y.Map)) continue;
      for (const [noteId, raw] of [...notes.entries()]) {
        const note = readNote(raw);
        if (note && !channels.has(note.ch)) {
          notes.delete(noteId);
          fix(`note ${patternId}/${noteId} removed: channel ${note.ch} doesn't exist`);
        }
      }
    }
  },
};

const clipsToPattern: ReferenceRule = {
  from: "clips.pattern",
  to: "patterns",
  kind: "mandatory",
  enforce({ doc, fix }) {
    const patterns = doc.getMap("patterns");
    const clips = doc.getMap("clips");
    for (const [clipId, raw] of [...clips.entries()]) {
      const clip = readClip(raw);
      if (clip && isPatternClip(clip) && !(patterns.get(clip.pattern) instanceof Y.Map)) {
        clips.delete(clipId);
        fix(`clip ${clipId} removed: pattern ${clip.pattern} doesn't exist`);
      }
    }
  },
};

const audioClipsToChannel: ReferenceRule = {
  from: "clips.channel",
  to: "channels",
  kind: "mandatory",
  enforce({ doc, fix }) {
    const channels = new Map(readChannels(doc.getMap("channels").entries()).map((channel) => [channel.ch, channel]));
    const samples = doc.getMap("samples");
    const clips = doc.getMap("clips");
    for (const [id, raw] of clips.entries()) {
      const clip = readClip(raw);
      if (!clip || !isAudioClip(clip) || clip.channel === undefined) continue;
      const channel = channels.get(clip.channel);
      if (!channel?.audioClip || !channel.sample || !samples.has(channel.sample)) {
        clips.delete(id);
        fix(`clip ${id} removed: Audio Clip channel has no source`);
      } else if (channel.sample !== clip.sample) {
        clips.set(id, { ...clip, sample: channel.sample });
        fix(`clip ${id} matched to its Audio Clip channel sample`);
      }
    }
  },
};

const audioClipsToSample: ReferenceRule = {
  from: "clips.sample",
  to: "samples",
  kind: "mandatory",
  enforce({ doc, fix }) {
    const samples = doc.getMap("samples");
    const clips = doc.getMap("clips");
    for (const [clipId, raw] of [...clips.entries()]) {
      const clip = readClip(raw);
      if (clip && isAudioClip(clip) && !samples.has(clip.sample)) {
        clips.delete(clipId);
        fix(`clip ${clipId} removed: sample ${clip.sample} isn't in the project`);
      }
    }
  },
};

const automationToChannel: ReferenceRule = {
  from: "clips.auto",
  to: "channels",
  kind: "mandatory",
  enforce({ doc, fix }) {
    const channels = existingChannels(doc.getMap("channels"));
    const clips = doc.getMap("clips");
    for (const [clipId, raw] of [...clips.entries()]) {
      const clip = readClip(raw);
      const target = clip && isAutoClip(clip) ? parseAutoTarget(clip.auto) : null;
      if (target?.kind === "channel" && !channels.has(target.ch)) {
        clips.delete(clipId);
        fix(`clip ${clipId} removed: channel ${target.ch} doesn't exist`);
      }
    }
  },
};

const channelToSample: ReferenceRule = {
  from: "channels.smp",
  to: "samples",
  kind: "optional",
  enforce({ doc, fix }) {
    const samples = doc.getMap("samples");
    const channels = doc.getMap("channels");
    for (const [key, id] of [...channels.entries()]) {
      if (!key.endsWith(".smp") || typeof id !== "string" || samples.has(id)) continue;
      channels.delete(key);
      fix(`channels.${key} cleared: sample ${id} isn't in the project`);
    }
  },
};

export const REFERENCE_RULES: readonly ReferenceRule[] = [notesToChannel, clipsToPattern, audioClipsToChannel, audioClipsToSample, automationToChannel, channelToSample];
