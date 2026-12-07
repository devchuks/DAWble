/**
 * The field tables: every flat value stored in the shared project, with its rules. Adding a
 * project setting, a channel setting or a track field means adding a line here (and, if it's
 * read into the snapshot, to that root's reader). Repair, the readers and the tests use these.
 */
import {
  BPM_DEFAULT,
  BPM_MAX,
  BPM_MIN,
  CHANNEL_COLORS,
  CHANNEL_LIMITS,
  CHANNEL_NAME_MAX,
  INSTRUMENTS,
  INSERTS,
  MIXER_LIMITS,
  MIXER_NAME_MAX,
  SCALES,
  SCHEMA_VERSION,
  TRACK_NAME_MAX,
  type ChannelKeyField,
} from "../schema";
import type { FieldSpec } from "./fields";
import { SAMPLE_ID } from "../audioFile";
import { EFFECT_SPECS } from "../devices";

/** `meta`: one value per key. */
export const META_FIELDS = {
  schemaVersion: { type: "int", min: SCHEMA_VERSION, max: SCHEMA_VERSION, def: SCHEMA_VERSION },
  projectName: { type: "text", max: 64 },
  bpm: { type: "real", min: BPM_MIN, max: BPM_MAX, def: BPM_DEFAULT, step: 0.01 },
  /** The project's key (scale highlighting): both present, or neither. */
  scale: { type: "choice", options: SCALES.map((s) => s.id) },
  keyRoot: { type: "int", min: 0, max: 11, def: 0, bad: "delete" },
  swing: { type: "int", min: 0, max: 100, def: 0 },
} as const satisfies Record<string, FieldSpec>;

/** `channels`: one key per channel and field, `"{ch}.{field}"`. */
export const CHANNEL_FIELD_SPECS = {
  vol: { type: "int", ...CHANNEL_LIMITS.vol },
  pan: { type: "int", ...CHANNEL_LIMITS.pan },
  root: { type: "int", ...CHANNEL_LIMITS.root },
  fine: { type: "int", ...CHANNEL_LIMITS.fine },
  cut: { type: "int", ...CHANNEL_LIMITS.cut },
  name: { type: "text", max: CHANNEL_NAME_MAX },
  inst: { type: "choice", options: INSTRUMENTS.map((i) => i.id) },
  // A bad colour or order is removed rather than clamped: the default (from the id) is better.
  col: { type: "int", min: 0, max: CHANNEL_COLORS - 1, def: 0, bad: "delete" },
  order: { type: "real", min: -1e9, max: 1e9, def: 0, bad: "delete" },
  del: { type: "time" },
  smp: { type: "id", pattern: SAMPLE_ID },
  ac: { type: "int", min: 1, max: 1, def: 1, bad: "delete" },
  out: { type: "int", min: 0, max: INSERTS, def: 0, bad: "delete" },
} as const satisfies Record<ChannelKeyField, FieldSpec>;

/** `mixer`: per track `"{n}.{field}"` (n = 0 for the master, 1–16 inserts). */
export const MIXER_FIELD_SPECS = {
  vol: { type: "int", ...MIXER_LIMITS.vol },
  pan: { type: "int", ...MIXER_LIMITS.pan },
  sep: { type: "int", ...MIXER_LIMITS.sep },
  name: { type: "text", max: MIXER_NAME_MAX },
} as const satisfies Record<string, FieldSpec>;
export const SEND_SPEC = { type: "int", ...MIXER_LIMITS.send } as const satisfies FieldSpec;
export const EFFECT_SLOT_SPEC = { type: "choice", options: EFFECT_SPECS.map((e) => e.id) } as const satisfies FieldSpec;
/** `"{n}.fx{s}.off"`: 1 when the slot's effect is switched off (absent: on). */
export const EFFECT_OFF_SPEC = { type: "int", min: 1, max: 1, def: 1, bad: "delete" } as const satisfies FieldSpec;

/** `tracks`: the name of each Arrangement track, keyed `"{track}"`. */
export const TRACK_NAME_SPEC = { type: "text", max: TRACK_NAME_MAX } as const satisfies FieldSpec;
