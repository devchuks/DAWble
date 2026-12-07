/**
 * Layout of the shared Y.Doc, transaction origins, and read-only snapshots of it.
 * See docs/03-data-model.md#document-layout.
 */
import * as Y from "yjs";
import {
  BIN_MS,
  BPM_DEFAULT,
  DEFAULT_LENGTH_STEPS,
  SCHEMA_VERSION,
  type ChannelInfo,
  type Clip,
  type MixerTrack,
  type LengthSteps,
  type Note,
  type ProjectKey, isPatternClip, channelKey } from "./schema";
import {
  readClip,
  readTimestamp,
} from "./sanitize";

import { notesOf, readAllRoots, type SampleEntry } from "./model";

const LOCAL_TAG = "dawble-local";

/** Origin of a user edit. Only these are undoable. Never use `null` for edits. */
export interface LocalOrigin {
  readonly tag: typeof LOCAL_TAG;
  /** Shown after undo/redo, e.g. "Undid: Move notes". */
  readonly label: string;
  readonly patternId: string | null;
}

export const localOrigin = (label: string, patternId: string | null = null): LocalOrigin =>
  Object.freeze({ tag: LOCAL_TAG, label, patternId });

export const isLocalOrigin = (origin: unknown): origin is LocalOrigin =>
  typeof origin === "object" && origin !== null && (origin as { tag?: unknown }).tag === LOCAL_TAG;

export const originLabel = (origin: unknown) =>
  isLocalOrigin(origin) ? origin : { label: "Edit", patternId: null };

/** Origin of undo/redo writes. They move steps between stacks and never become new steps. */
export const UNDO = Object.freeze({ tag: "dawble-undo" });
/** Origin of server repairs and the bin purge. Never undoable. */
export const SERVER = Object.freeze({ tag: "dawble-server" });
/** Origin of seeding and migrations. Never undoable. */
export const SYSTEM = Object.freeze({ tag: "dawble-system" });

export type YPattern = Y.Map<unknown>;

export const getMeta = (doc: Y.Doc) => doc.getMap<unknown>("meta");
export const getPatterns = (doc: Y.Doc) => doc.getMap<unknown>("patterns");

/**
 * True when the project was saved by a newer DAWble than this one. This client then doesn't
 * edit it (commands and undo do nothing), because it would drop or misread fields it doesn't
 * know; the screen says "Reload to edit".
 */
export const isNewerSchema = (doc: Y.Doc) => {
  const v = getMeta(doc).get("schemaVersion");
  return typeof v === "number" && v > SCHEMA_VERSION;
};
/** Channel settings, flat: `"{ch}.{field}"` → number (see schema.channelKey). */
export const getChannels = (doc: Y.Doc) => doc.getMap<unknown>("channels");
/** Arrangement clips: clipId → Clip (immutable JSON). */
export const getClips = (doc: Y.Doc) => doc.getMap<unknown>("clips");
/** Arrangement track names: `"{track}"` → name. A missing key shows "Track N". */
export const getTracks = (doc: Y.Doc) => doc.getMap<unknown>("tracks");
export const getMixer = (doc: Y.Doc) => doc.getMap<unknown>("mixer");
/** The sample list: sample id → SampleInfo (immutable JSON). */
export const getSamples = (doc: Y.Doc) => doc.getMap<unknown>("samples");

export function getPattern(doc: Y.Doc, id: string): YPattern | undefined {
  const p = getPatterns(doc).get(id);
  return p instanceof Y.Map ? (p as YPattern) : undefined;
}

export const getNotes = (pattern: YPattern): Y.Map<unknown> | undefined => notesOf(pattern);

/** Adds a pattern map. Must be called inside a transaction. */
export function insertPattern(doc: Y.Doc, id: string, name: string, now: number): YPattern {
  const pattern = new Y.Map<unknown>();
  getPatterns(doc).set(id, pattern);
  pattern.set("name", name);
  pattern.set("lengthSteps", DEFAULT_LENGTH_STEPS);
  pattern.set("created", now);
  pattern.set("deleted", null);
  pattern.set("notes", new Y.Map<unknown>());
  return pattern;
}

/**
 * The channels a new project starts with, in this order (owner, 30 Nov 2026: "we need more
 * instruments more than keys as the default"): Kick, Snare, Clap, Closed hat, Open hat, Perc, 808,
 * Keys, Pad, Pluck. Kick, Clap, Hat, 808 and Keys are the built-in channels 0–4, which exist with
 * nothing stored (so older projects keep exactly their five); the others are written with fixed
 * ids, placed between them by `order`.
 */
export const TEMPLATE_CHANNELS: readonly { ch: number; inst: string; name: string; order: number; col: number }[] = [
  { ch: 1000, inst: "snare", name: "Snare", order: 0.5, col: 5 },
  { ch: 1001, inst: "ohat", name: "Open hat", order: 2.5, col: 6 },
  { ch: 1002, inst: "rim", name: "Perc", order: 2.75, col: 7 },
  { ch: 1003, inst: "pad", name: "Pad", order: 5, col: 8 },
  { ch: 1004, inst: "pluck", name: "Pluck", order: 6, col: 9 },
];

/**
 * Writes the starting state of a brand-new project. In multiplayer this runs only on the
 * server at room creation (two browsers seeding at once would lose one seed).
 */
export function seedProject(doc: Y.Doc, firstPatternId: string, now: number, options: { template?: boolean } = {}) {
  doc.transact(() => {
    const meta = getMeta(doc);
    meta.set("schemaVersion", SCHEMA_VERSION);
    meta.set("bpm", BPM_DEFAULT);
    insertPattern(doc, firstPatternId, "Pattern 1", now);
    if (options.template === false) return; // tests of the five built-in channels alone
    const channels = getChannels(doc);
    channels.set(channelKey(2, "name"), "Closed hat");
    for (const c of TEMPLATE_CHANNELS) {
      channels.set(channelKey(c.ch, "inst"), c.inst);
      channels.set(channelKey(c.ch, "name"), c.name);
      channels.set(channelKey(c.ch, "order"), c.order);
      channels.set(channelKey(c.ch, "col"), c.col);
    }
  }, SYSTEM);
}

/** The pattern a clip places, or "" for an audio clip. */
const patternOf = (c: Clip | null) => (c && isPatternClip(c) ? c.pattern : "");

/**
 * Removes patterns that have been in the bin longer than 30 days, and their clips in the
 * Arrangement. Server-side in M1.
 */
export function purgeBin(doc: Y.Doc, now: number, origin: object = SERVER): string[] {
  const purged: string[] = [];
  const patterns = getPatterns(doc);
  const clips = getClips(doc);
  doc.transact(() => {
    for (const [id, value] of patterns.entries()) {
      if (!(value instanceof Y.Map)) continue;
      const deleted = readTimestamp(value.get("deleted"));
      if (deleted !== null && now - deleted > BIN_MS) {
        patterns.delete(id);
        purged.push(id);
      }
    }
    if (purged.length)
      for (const [id, value] of [...clips.entries()])
        if (purged.includes(patternOf(readClip(value)))) clips.delete(id);
  }, origin);
  return purged;
}

// ---------- Read-only snapshots ----------

export interface NoteEntry {
  readonly id: string;
  readonly note: Note;
}

export interface PatternSnapshot {
  readonly id: string;
  readonly name: string;
  readonly lengthSteps: LengthSteps;
  readonly created: number;
  readonly deleted: number | null;
  /** Its colour in the Arrangement (an index into the channel colours), or null for none. */
  readonly color: number | null;
  /** Sorted by tick, then channel, pitch and id, so every peer lists them in the same order. */
  readonly notes: readonly NoteEntry[];
}

export interface ClipEntry {
  readonly id: string;
  readonly clip: Clip;
}

export interface ProjectSnapshot {
  readonly schemaVersion: number;
  readonly projectName: string | null;
  readonly bpm: number;
  /** Swing, 0–100 % (applied at playback). */
  readonly swing: number;
  /** The project's key and scale, or null when none is chosen. */
  readonly key: ProjectKey | null;
  /** Live and binned patterns, ordered by creation time then id. */
  readonly patterns: readonly PatternSnapshot[];
  /** Every channel (built-in and added, deleted ones flagged), sorted by order; defaults filled in. */
  readonly channels: readonly ChannelInfo[];
  /** Arrangement clips, sorted by start, then track and id. */
  readonly clips: readonly ClipEntry[];
  /** Arrangement track names, one per track; null where the track hasn't been named. */
  readonly trackNames: readonly (string | null)[];
  /** The project's samples, by name. */
  readonly samples: readonly SampleEntry[];
  /** The master (index 0) and the inserts, defaults filled in. */
  readonly mixer: readonly MixerTrack[];
}

/** The whole project as a snapshot, read fresh (every root in `shared/model/`). */
export const readProject = (doc: Y.Doc): ProjectSnapshot => readAllRoots(doc);

// Readers that live with their root in shared/model/, re-exported for existing imports.
export { compareClipEntries, compareNoteEntries, readClipEntries, readPatternSnapshot } from "./model";

/**
 * Canonical JSON of the project: sorted keys and sorted lists, so two synced peers always
 * produce the same string. Hashing Yjs's encoded bytes would be wrong: equal docs can encode
 * differently.
 */
export function canonicalJson(snapshot: ProjectSnapshot): string {
  return JSON.stringify(snapshot, (_key, value: unknown) => {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const sorted: Record<string, unknown> = {};
      for (const k of Object.keys(value).sort()) sorted[k] = (value as Record<string, unknown>)[k];
      return sorted;
    }
    return value;
  });
}

/** Channels on screen (not deleted), in order. */
export const liveChannels = (channels: readonly ChannelInfo[]) => channels.filter((c) => c.deleted === null);

/** One channel by id, deleted or not. */
export const channelById = (channels: readonly ChannelInfo[], ch: number) => channels.find((c) => c.ch === ch);
