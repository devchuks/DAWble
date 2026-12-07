/**
 * `patterns`: patternId → Y.Map { name, lengthSteps, created, deleted, notes: Y.Map<noteId, Note> }.
 * The only nested root. See docs/03-data-model.md.
 */
import * as Y from "yjs";
import { LENGTH_STEPS, MAX_NOTES_PER_PATTERN, MAX_PATTERNS, PATTERN_NAME_MAX } from "../schema";
import { isValidNote, readLengthSteps, readNote, readPatternColor, readPatternName, readTimestamp } from "../sanitize";
import type { NoteEntry, PatternSnapshot } from "../doc";
import type { RootSpec } from "./root";

const PATTERN_KEYS = new Set(["name", "lengthSteps", "created", "deleted", "notes", "color"]);
/** A bin timestamp more than a minute in the future is a wrong clock (or abuse). */
const FUTURE_SLACK_MS = 60_000;

/** The notes map of a pattern map, if it is one. */
export function notesOf(pattern: Y.Map<unknown>): Y.Map<unknown> | undefined {
  const n = pattern.get("notes");
  return n instanceof Y.Map ? (n as Y.Map<unknown>) : undefined;
}

export const compareNoteEntries = (a: NoteEntry, b: NoteEntry) =>
  a.note.tick - b.note.tick || a.note.ch - b.note.ch || a.note.pitch - b.note.pitch || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export function readPatternSnapshot(id: string, pattern: Y.Map<unknown>): PatternSnapshot {
  const notes: NoteEntry[] = [];
  const notesMap = notesOf(pattern);
  if (notesMap) {
    for (const [noteId, value] of notesMap.entries()) {
      const note = readNote(value);
      if (note) notes.push({ id: noteId, note });
    }
  }
  notes.sort(compareNoteEntries);
  return {
    id,
    name: readPatternName(pattern.get("name")),
    lengthSteps: readLengthSteps(pattern.get("lengthSteps")),
    created: readTimestamp(pattern.get("created")) ?? 0,
    deleted: readTimestamp(pattern.get("deleted")),
    color: readPatternColor(pattern.get("color")),
    notes,
  };
}

export const patternsRoot: RootSpec = {
  name: "patterns",
  observe: "deep",
  // Only notes may be deleted by undo. A pattern or its fields briefly missing when you edited
  // (an update still on its way) must not be deleted; undoing "new pattern" bins it instead.
  undoMayDelete: (path) => path.length === 2 && path[1] === "notes",
  read(map, previous, touched) {
    // Only patterns this transaction touched get new objects.
    const before = new Map((previous?.patterns ?? []).map((p) => [p.id, p]));
    const patterns: PatternSnapshot[] = [];
    for (const [id, value] of map.entries()) {
      if (!(value instanceof Y.Map)) continue;
      const kept = touched !== "all" && !touched.has(id) ? before.get(id) : undefined;
      patterns.push(kept ?? readPatternSnapshot(id, value as Y.Map<unknown>));
    }
    patterns.sort((a, b) => a.created - b.created || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return { patterns };
  },
  repair(map, { now, fix }) {
    const live: { id: string; created: number; binned: number | null }[] = [];
    for (const [id, value] of [...map.entries()]) {
      if (!(value instanceof Y.Map)) {
        map.delete(id);
        fix(`pattern ${id} was not a map`);
        continue;
      }
      const p = value as Y.Map<unknown>;
      for (const key of [...p.keys()])
        if (!PATTERN_KEYS.has(key)) {
          p.delete(key);
          fix(`pattern ${id}.${key} removed`);
        }
      const name = p.get("name");
      if (typeof name !== "string" || name.length > PATTERN_NAME_MAX || name !== name.trim() || !name) {
        p.set("name", readPatternName(name));
        fix(`pattern ${id} name fixed`);
      }
      if (!LENGTH_STEPS.includes(p.get("lengthSteps") as never)) {
        p.set("lengthSteps", readLengthSteps(p.get("lengthSteps")));
        fix(`pattern ${id} length fixed`);
      }
      if (p.has("color") && readPatternColor(p.get("color")) === null) {
        p.delete("color");
        fix(`pattern ${id} colour removed`);
      }
      const created = p.get("created");
      if (typeof created !== "number" || !Number.isFinite(created) || created < 0) {
        p.set("created", now);
        fix(`pattern ${id} created fixed`);
      }
      const deleted = p.get("deleted");
      if (deleted !== null && (typeof deleted !== "number" || !Number.isFinite(deleted) || deleted < 0)) {
        p.set("deleted", now);
        fix(`pattern ${id} deleted fixed`);
      } else if (typeof deleted === "number" && deleted > now + FUTURE_SLACK_MS) {
        p.set("deleted", now);
        fix(`pattern ${id} deleted was in the future`);
      }

      let notes = p.get("notes");
      if (!(notes instanceof Y.Map)) {
        notes = new Y.Map<unknown>();
        p.set("notes", notes);
        fix(`pattern ${id} notes replaced`);
      }
      const noteMap = notes as Y.Map<unknown>;
      const kept: NoteEntry[] = [];
      for (const [noteId, raw] of [...noteMap.entries()]) {
        if (isValidNote(raw)) {
          kept.push({ id: noteId, note: raw });
          continue;
        }
        const clamped = readNote(raw);
        if (clamped && isValidNote(clamped)) {
          noteMap.set(noteId, clamped);
          kept.push({ id: noteId, note: clamped });
          fix(`note ${noteId} clamped`);
        } else {
          noteMap.delete(noteId);
          fix(`note ${noteId} removed`);
        }
      }
      if (kept.length > MAX_NOTES_PER_PATTERN) {
        kept.sort(compareNoteEntries);
        for (const extra of kept.slice(MAX_NOTES_PER_PATTERN)) noteMap.delete(extra.id);
        fix(`pattern ${id}: ${kept.length - MAX_NOTES_PER_PATTERN} notes over the limit removed`);
      }
      const binned = p.get("deleted");
      live.push({ id, created: p.get("created") as number, binned: typeof binned === "number" ? binned : null });
    }
    if (live.length > MAX_PATTERNS) {
      // Over the limit, the bin goes first (oldest binned first), then the newest made: a pattern in
      // use is never removed to make room for one in the bin (cross-check finding 3).
      live.sort((a, b) =>
        (a.binned === null) !== (b.binned === null)
          ? a.binned === null
            ? -1
            : 1
          : a.binned !== null && b.binned !== null && a.binned !== b.binned
            ? b.binned - a.binned
            : a.created - b.created || (a.id < b.id ? -1 : 1),
      );
      for (const extra of live.slice(MAX_PATTERNS)) map.delete(extra.id);
      fix(`${live.length - MAX_PATTERNS} patterns over the limit removed`);
    }
  },
};
