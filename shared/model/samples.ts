/**
 * `samples`: the project's sample list, sample id (the file's SHA-256) → SampleInfo (one
 * immutable JSON value). The file itself is in the room's storage and each browser's copy
 * (src/samples/store.ts); this list is what channels and audio clips point at.
 */
import type * as Y from "yjs";
import { MAX_SAMPLES, SAMPLE_MAX_MS, SAMPLE_NAME_MAX, isAuthorId, type SampleInfo } from "../schema";
import { isSampleId, SAMPLE_MAX_BYTES } from "../audioFile";
import { cleanText } from "./fields";
import type { RootSpec } from "./root";

/** References to a listed sample, including stored channels in the bin. */
export function sampleUses(doc: import("yjs").Doc, id: string) {
  const channels: string[] = [];
  const clips: string[] = [];
  for (const [key, value] of getChannels(doc).entries())
    if (key.endsWith(".smp") && value === id) channels.push(key);
  for (const [key, value] of getClips(doc).entries())
    if ((value as { sample?: unknown } | null)?.sample === id) clips.push(key);
  return { channels, clips };
}
import { getChannels, getClips } from "../doc";

export interface SampleEntry {
  readonly id: string;
  readonly info: SampleInfo;
}

const whole = (v: unknown, lo: number, hi: number) => Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi;

/** A stored sample entry made usable: name cleaned, numbers clamped. Null when unusable. */
export function readSampleInfo(v: unknown): SampleInfo | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const name = cleanText(o.name, SAMPLE_NAME_MAX);
  if (!name || typeof o.bytes !== "number" || !Number.isFinite(o.bytes) || typeof o.ms !== "number" || !Number.isFinite(o.ms)) return null;
  return {
    name,
    bytes: Math.min(SAMPLE_MAX_BYTES, Math.max(1, Math.round(o.bytes))),
    ms: Math.min(SAMPLE_MAX_MS, Math.max(1, Math.round(o.ms))),
    ...(isAuthorId(o.by) ? { by: o.by } : {}),
  };
}

export const isValidSampleInfo = (v: unknown): v is SampleInfo => {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  return (
    Object.keys(o).length === ("by" in o ? 4 : 3) &&
    (!("by" in o) || isAuthorId(o.by)) &&
    typeof o.name === "string" &&
    cleanText(o.name, SAMPLE_NAME_MAX) === o.name &&
    o.name !== "" &&
    whole(o.bytes, 1, SAMPLE_MAX_BYTES) &&
    whole(o.ms, 1, SAMPLE_MAX_MS)
  );
};

export function readSampleEntries(map: Y.Map<unknown>): SampleEntry[] {
  const out: SampleEntry[] = [];
  for (const [id, value] of map.entries()) {
    const info = isSampleId(id) ? readSampleInfo(value) : null;
    if (info) out.push({ id, info });
  }
  return out.sort((a, b) => a.info.name.localeCompare(b.info.name) || (a.id < b.id ? -1 : 1));
}

export const samplesRoot: RootSpec = {
  name: "samples",
  observe: "flat",
  // Never removed by undo: a partner's channel or clip may use a sample you added.
  undoMayDelete: () => false,
  read: (map) => ({ samples: readSampleEntries(map) }),
  repair(map, { doc, fix }) {
    let kept = 0;
    // Over the limit, samples nothing uses go first: one in use (and the clips using it) is never
    // removed to make room (cross-check finding 3).
    const used = new Set<string>();
    for (const [key, v] of getChannels(doc).entries()) if (key.endsWith(".smp") && typeof v === "string") used.add(v);
    for (const v of getClips(doc).values()) {
      const s = (v as { sample?: unknown } | null)?.sample;
      if (typeof s === "string") used.add(s);
    }
    const order = [...map.entries()].sort(([a], [b]) => (used.has(a) !== used.has(b) ? (used.has(a) ? -1 : 1) : a < b ? -1 : 1));
    for (const [id, raw] of order) {
      const info = isSampleId(id) ? (isValidSampleInfo(raw) ? raw : readSampleInfo(raw)) : null;
      if (!info || kept >= MAX_SAMPLES) {
        map.delete(id);
        fix(`sample ${id} removed`);
        continue;
      }
      kept++;
      if (info !== raw) {
        map.set(id, info);
        fix(`sample ${id} fixed`);
      }
    }
  },
};
