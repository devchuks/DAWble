/** `clips`: the Arrangement, clipId → Clip (one immutable JSON value each). */
import type * as Y from "yjs";
import { MAX_CLIPS } from "../schema";
import { isValidClip, readClip } from "../sanitize";
import type { ClipEntry } from "../doc";
import type { RootSpec } from "./root";

export const compareClipEntries = (a: ClipEntry, b: ClipEntry) =>
  a.clip.tick - b.clip.tick || a.clip.track - b.clip.track || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export function readClipEntries(map: Y.Map<unknown>): ClipEntry[] {
  const out: ClipEntry[] = [];
  for (const [id, value] of map.entries()) {
    const clip = readClip(value);
    if (clip) out.push({ id, clip });
  }
  return out.sort(compareClipEntries);
}

export const clipsRoot: RootSpec = {
  name: "clips",
  observe: "flat",
  undoMayDelete: () => true,
  read: (map) => ({ clips: readClipEntries(map) }),
  // Shape only; that the pattern exists is a reference rule (`references.ts`).
  repair(map, { fix }) {
    const kept: ClipEntry[] = [];
    for (const [clipId, raw] of [...map.entries()]) {
      const clip = isValidClip(raw) ? raw : readClip(raw);
      if (!clip) {
        map.delete(clipId);
        fix(`clip ${clipId} removed`);
        continue;
      }
      if (clip !== raw) {
        map.set(clipId, clip);
        fix(`clip ${clipId} clamped`);
      }
      kept.push({ id: clipId, clip });
    }
    if (kept.length > MAX_CLIPS) {
      kept.sort(compareClipEntries);
      for (const extra of kept.slice(MAX_CLIPS)) map.delete(extra.id);
      fix(`${kept.length - MAX_CLIPS} clips over the limit removed`);
    }
  },
};
