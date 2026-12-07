/** Arrangement clips. One transaction, one undo step each (see `../commands.ts`). */
import * as Y from "yjs";
import { clipSpeedAtTempo, isAudioClip, isAutoClip, isPatternClip, MAX_CLIPS, MAX_PATTERNS, PPQ, TRACK_COUNT, type Clip } from "../schema";
import { parseAutoTarget } from "../automation";
import {
  readClip,
  readLengthSteps,
  readNote,
  readPatternColor,
  readPatternName,
  readTimestamp,
  sameClip,
} from "../sanitize";
import {
  getClips,
  getNotes,
  getPattern,
  getPatterns,
  insertPattern,
} from "../doc";
import type { CommandContext } from "./context";
import { type ClipPatch } from "./types";

export function clipsCommands(ctx: CommandContext) {
  const { doc, newId, now, transact, label, stamp, room, channelInfo } = ctx;
  const clipsFull = `A song holds at most ${MAX_CLIPS.toLocaleString("en-GB")} clips`;

  return {
    /** Places clips (one undo step). Returns their ids. */
    addClips(inputs: readonly Clip[], verb = "Add"): string[] {
      const clips = getClips(doc);
      const made: Clip[] = [];
      for (const raw of inputs) {
        const clip = readClip(raw);
        if (!clip) continue;
        if (isAudioClip(clip) && clip.channel !== undefined) {
          const channel = channelInfo(clip.channel);
          if (channel?.audioClip && channel.deleted === null && channel.sample) made.push(stamp({ ...clip, sample: channel.sample }));
        } else made.push(stamp(clip));
      }
      if (!made.length) return [];
      if (!room(clips.size + made.length <= MAX_CLIPS, clipsFull)) return [];
      const ids = made.map(() => newId());
      transact(label(verb, "clip", made.length), null, () => made.forEach((c, i) => clips.set(ids[i]!, c)));
      return ids;
    },

    /** Commits a move or resize of clips. Clips deleted meanwhile are skipped. */
    updateClips(changes: readonly ClipPatch[], verb = "Move") {
      const clips = getClips(doc);
      const writes: [string, Clip][] = [];
      for (const { id, patch } of changes) {
        const current = readClip(clips.get(id));
        if (!current) continue;
        const { mute, ...rest } = patch;
        const place = { track: rest.track ?? current.track, tick: rest.tick ?? current.tick, len: rest.len ?? current.len };
        const merged: Record<string, unknown> = {
          ...current,
          ...(isAudioClip(current) ? { ...rest, points: undefined } : isAutoClip(current) ? { ...place, points: rest.points ?? current.points } : place),
        };
        if (!isAutoClip(current)) delete merged.points;
        if (!isAudioClip(current) && !isAutoClip(current) && rest.start !== undefined) merged.start = rest.start;
        if (rest.once === false) delete merged.once;
        else if (rest.once === true && !isAudioClip(current) && !isAutoClip(current)) merged.once = true;
        if (mute === false) delete merged.mute;
        else if (mute === true) merged.mute = true;
        const next = readClip(merged);
        if (next && !sameClip(current, next)) writes.push([id, next]);
      }
      if (writes.length)
        transact(label(verb, "clip", writes.length), null, () => writes.forEach(([id, c]) => clips.set(id, c)));
    },

    /**
     * Cuts a clip in two at `at` (a tick inside it). An audio clip's left part keeps the fade in and
     * its right part starts that much later in the file and keeps the fade out; `msPerTick` is the
     * tempo now (audio plays at its own speed). A pattern clip's right part starts that far into
     * the pattern (FL's slice tool). Returns the new clip's id.
     */
    cutClip(id: string, at: number, msPerTick: number): string | null {
      return this.cutClips([id], at, msPerTick)[0] ?? null;
    },

    /** Cuts every clip in `ids` that `at` falls inside (one undo step). Returns the new clips' ids. */
    cutClips(ids: readonly string[], at: number, msPerTick: number): string[] {
      const clips = getClips(doc);
      if (!(msPerTick > 0)) return [];
      const writes: [string, Clip][] = [];
      for (const id of ids) {
        const c = readClip(clips.get(id));
        if (!c || isAutoClip(c) || at <= c.tick || at >= c.tick + c.len) continue;
        let left: Clip | null;
        let right: Clip | null;
        if (isAudioClip(c)) {
          left = readClip({ ...c, len: at - c.tick, fadeOut: 0 });
          // A stretched clip moves through the file at its speed.
          const speed = clipSpeedAtTempo(c, 60000 / (PPQ * msPerTick));
          right = readClip({ ...c, tick: at, len: c.tick + c.len - at, offset: c.offset + (at - c.tick) * msPerTick * speed, fadeIn: 0 });
        } else {
          left = readClip({ ...c, len: at - c.tick });
          right = readClip({ ...c, tick: at, len: c.tick + c.len - at, start: (c.start ?? 0) + at - c.tick });
        }
        if (left && right) writes.push([id, left], [newId(), right]);
      }
      if (!writes.length) return [];
      if (!room(clips.size + writes.length / 2 <= MAX_CLIPS, clipsFull)) return [];
      transact(label("Cut", "clip", writes.length / 2), null, () => writes.forEach(([id, c]) => clips.set(id, c)));
      return writes.filter((_, i) => i % 2 === 1).map(([id]) => id);
    },

    /**
     * FL's "Make unique": each pattern clip in `ids` gets its own copy of its pattern (clips that
     * shared a pattern among `ids` share the one copy). One undo step. Returns the new patterns' ids.
     */
    makeUnique(ids: readonly string[]): string[] {
      const clips = getClips(doc);
      const patterns = getPatterns(doc);
      const targets = ids.flatMap((id) => {
        const c = readClip(clips.get(id));
        return c && isPatternClip(c) && getPattern(doc, c.pattern) ? [{ id, clip: c }] : [];
      });
      const sources = [...new Set(targets.map((t) => t.clip.pattern))];
      if (!sources.length) return [];
      const live = [...patterns.values()].filter((p) => p instanceof Y.Map && readTimestamp(p.get("deleted")) === null).length;
      if (!room(live + sources.length <= MAX_PATTERNS, `A project holds at most ${MAX_PATTERNS} patterns`)) return [];
      const copies = new Map(sources.map((s) => [s, newId()]));
      transact(label("Make unique", "clip", targets.length), null, () => {
        for (const [source, copyId] of copies) {
          const from = getPattern(doc, source)!;
          const copy = insertPattern(doc, copyId, readPatternName(`${readPatternName(from.get("name"))} copy`), now());
          copy.set("lengthSteps", readLengthSteps(from.get("lengthSteps")));
          const color = readPatternColor(from.get("color"));
          if (color !== null) copy.set("color", color);
          const a = getNotes(from);
          const b = getNotes(copy);
          if (a && b)
            for (const [noteId, value] of a.entries()) {
              const note = readNote(value);
              if (note) b.set(noteId, stamp(note));
            }
        }
        for (const t of targets) {
          const next = readClip({ ...t.clip, pattern: copies.get(t.clip.pattern) });
          if (next) clips.set(t.id, next);
        }
      });
      return [...copies.values()];
    },

    /**
     * FL's "Create automation clip": a flat curve at the setting's current value (0–1), from the
     * song's start over `len` ticks, on the first track free there. Returns its id.
     */
    addAutomationClip(target: string, value: number, len: number): string | null {
      if (!parseAutoTarget(target)) return null;
      const clips = getClips(doc);
      if (!room(clips.size < MAX_CLIPS, clipsFull)) return null;
      const placed = [...clips.values()].map(readClip).filter((c): c is Clip => c !== null);
      const track = [...Array(TRACK_COUNT).keys()].find((t) => !placed.some((c) => c.track === t && c.tick < len)) ?? 0;
      const v = Math.min(1, Math.max(0, value));
      const clip = readClip({ auto: target, track, tick: 0, len, points: [{ t: 0, v }, { t: len, v }] });
      if (!clip) return null;
      const id = newId();
      transact("Add automation clip", null, () => clips.set(id, stamp(clip)));
      return id;
    },

    deleteClips(ids: readonly string[], verb = "Delete") {
      const clips = getClips(doc);
      const targets = ids.filter((id) => clips.has(id));
      if (targets.length)
        transact(label(verb, "clip", targets.length), null, () => targets.forEach((id) => clips.delete(id)));
    },
  };
}
