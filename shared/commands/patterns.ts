/** Patterns: create, rename, length, bin and restore, duplicate, split by channel. One transaction, one undo step each (see `../commands.ts`). */
import * as Y from "yjs";
import {
  MAX_PATTERNS,
  TRACK_COUNT,
  isLengthSteps,
  type ChannelIndex,
  type LengthSteps,
  type Note,
  isPatternClip,
} from "../schema";
import {
  readClip,
  readLengthSteps,
  readNote,
  readPatternColor,
  readPatternName,
  readTimestamp,
} from "../sanitize";
import {
  getClips,
  getNotes,
  getPattern,
  getPatterns,
  insertPattern,
} from "../doc";
import type { CommandContext } from "./context";

export function patternsCommands(ctx: CommandContext) {
  const { doc, newId, now, transact, channelName, stamp, room } = ctx;
  const livePatterns = () =>
    [...getPatterns(doc).values()].filter((p) => p instanceof Y.Map && readTimestamp(p.get("deleted")) === null).length;
  const patternsFull = `A project holds at most ${MAX_PATTERNS} patterns`;

  return {
    /** Returns the new pattern's id. */
    createPattern(name?: string): string | null {
      if (!room(livePatterns() < MAX_PATTERNS, patternsFull)) return null;
      const id = newId();
      const count = getPatterns(doc).size;
      transact("New pattern", id, () =>
        insertPattern(doc, id, readPatternName(name, `Pattern ${count + 1}`), now()),
      );
      return id;
    },

    renamePattern(patternId: string, name: string) {
      const pattern = getPattern(doc, patternId);
      if (!pattern) return;
      const next = readPatternName(name, readPatternName(pattern.get("name")));
      if (pattern.get("name") === next) return;
      transact("Rename pattern", patternId, () => pattern.set("name", next));
    },

    /** A pattern's colour in the Arrangement (an index into the channel colours); null removes it. */
    setPatternColor(patternId: string, color: number | null) {
      const pattern = getPattern(doc, patternId);
      if (!pattern) return;
      const next = readPatternColor(color);
      if (readPatternColor(pattern.get("color")) === next) return;
      transact("Change pattern colour", patternId, () => (next === null ? pattern.delete("color") : pattern.set("color", next)));
    },

    /** Notes past the new end are kept (hidden), so shortening never destroys a partner's work. */
    setPatternLength(patternId: string, steps: LengthSteps) {
      const pattern = getPattern(doc, patternId);
      if (!pattern || !isLengthSteps(steps) || pattern.get("lengthSteps") === steps) return;
      transact("Change pattern length", patternId, () => pattern.set("lengthSteps", steps));
    },

    /** Soft delete: the pattern moves to the bin and can be restored for 30 days. */
    deletePattern(patternId: string) {
      const pattern = getPattern(doc, patternId);
      if (!pattern || readTimestamp(pattern.get("deleted")) !== null) return;
      transact("Delete pattern", patternId, () => pattern.set("deleted", now()));
    },

    restorePattern(patternId: string) {
      const pattern = getPattern(doc, patternId);
      if (!pattern || readTimestamp(pattern.get("deleted")) === null) return;
      transact("Restore pattern", patternId, () => pattern.set("deleted", null));
    },

    /** Copies a pattern (name, length, notes) into a new pattern. Returns its id. */
    duplicatePattern(patternId: string): string | null {
      const source = getPattern(doc, patternId);
      if (!source) return null;
      if (!room(livePatterns() < MAX_PATTERNS, patternsFull)) return null;
      const id = newId();
      const name = readPatternName(`${readPatternName(source.get("name"))} copy`);
      transact("Duplicate pattern", id, () => {
        const copy = insertPattern(doc, id, name, now());
        // Read through the sanitiser: a value can be briefly missing while an earlier update is
        // still on its way, and a raw copy would store that gap permanently (found by fuzz test).
        copy.set("lengthSteps", readLengthSteps(source.get("lengthSteps")));
        const color = readPatternColor(source.get("color"));
        if (color !== null) copy.set("color", color);
        const from = getNotes(source);
        const to = getNotes(copy);
        if (from && to)
          for (const [noteId, value] of from.entries()) {
            const note = readNote(value);
            if (note) to.set(noteId, stamp(note)); // a duplicate credits who duplicated it
          }
      });
      return id;
    },

    /**
     * FL Studio's "Split by channel": each channel with notes in the pattern gets a pattern of its
     * own ("Beat - Kick", …) with those notes and the same length. In the Arrangement, every clip
     * of the pattern is replaced by clips of the new patterns, one per track from the clip's own
     * track down. The original goes to the bin, so it can be restored. One edit, one undo step.
     * Returns the new patterns' ids (none if the pattern has fewer than two channels, or there
     * isn't room for more patterns).
     */
    splitPatternByChannel(patternId: string): string[] {
      const source = getPattern(doc, patternId);
      const from = source ? getNotes(source) : undefined;
      if (!source || !from || readTimestamp(source.get("deleted")) !== null) return [];
      const byChannel = new Map<ChannelIndex, [string, Note][]>();
      for (const [noteId, value] of from.entries()) {
        const note = readNote(value);
        if (note) byChannel.set(note.ch, [...(byChannel.get(note.ch) ?? []), [noteId, note]]);
      }
      const channels = [...byChannel.keys()].sort((a, b) => a - b);
      if (channels.length < 2) return [];
      const live = [...getPatterns(doc).values()].filter(
        (p) => p instanceof Y.Map && readTimestamp(p.get("deleted")) === null,
      ).length;
      if (!room(live - 1 + channels.length <= MAX_PATTERNS, patternsFull)) return [];
      const name = readPatternName(source.get("name"));
      const length = readLengthSteps(source.get("lengthSteps"));
      // Ids made from what is split (the pattern, the channel; each clip and channel), not random:
      // two people splitting the same pattern at once write the same keys and end up with one set,
      // instead of every slice playing twice (cross-check finding 41).
      const derived = (base: string, ch: ChannelIndex) => `${base.slice(0, 24)}-c${ch}`;
      const ids = channels.map((ch) => derived(patternId, ch));
      const clips = getClips(doc);
      const placed = [...clips.entries()].flatMap(([clipId, value]) => {
        const clip = readClip(value);
        return clip && isPatternClip(clip) && clip.pattern === patternId ? [[clipId, clip] as const] : [];
      });
      const clipIds = placed.flatMap(([clipId]) => channels.map((ch) => derived(clipId, ch)));
      transact("Split pattern by channel", ids[0]!, () => {
        channels.forEach((ch, i) => {
          // A millisecond apart, so the list shows them in channel order (it sorts by creation time).
          const p = insertPattern(doc, ids[i]!, readPatternName(`${name} - ${channelName(ch)}`), now() + i);
          p.set("lengthSteps", length);
          const to = getNotes(p)!;
          for (const [noteId, note] of byChannel.get(ch)!) to.set(noteId, note);
        });
        placed.forEach(([clipId, clip], c) => {
          clips.delete(clipId);
          channels.forEach((_, i) =>
            clips.set(clipIds[c * channels.length + i]!, {
              ...clip,
              pattern: ids[i]!,
              track: Math.min(TRACK_COUNT - 1, clip.track + i),
            }),
          );
        });
        source.set("deleted", now());
      });
      return ids;
    },
  };
}
