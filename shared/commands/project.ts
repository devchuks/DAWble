/** Project settings (tempo, key) and Arrangement track names. One transaction, one undo step each (see `../commands.ts`). */
import {
  TRACK_COUNT,
  isScaleId,
} from "../schema";
import {
  cleanTrackName,
  readBpm,
} from "../sanitize";
import {
  getTracks,
  getMeta,
} from "../doc";
import type { CommandContext } from "./context";
import { cleanText, readNumber } from "../model/fields";
import { META_FIELDS } from "../model/specs";

export function projectCommands(ctx: CommandContext) {
  const { doc, transact } = ctx;

  return {
    setProjectName(name: string) {
      const meta = getMeta(doc);
      const next = cleanText(name, META_FIELDS.projectName.max);
      if ((meta.get("projectName") ?? "") === next) return;
      transact("Rename project", null, () => next ? meta.set("projectName", next) : meta.delete("projectName"));
    },

    /** The project's key for scale highlighting; null clears it. One edit. */
    setKey(key: { root: number; scale: string } | null) {
      const meta = getMeta(doc);
      const root = key ? Math.round(key.root) : null;
      if (key && (!isScaleId(key.scale) || !(root! >= 0 && root! <= 11))) return;
      if (meta.get("scale") === (key?.scale ?? undefined) && meta.get("keyRoot") === (root ?? undefined)) return;
      transact(key ? "Change key" : "Clear key", null, () => {
        if (key) {
          meta.set("scale", key.scale);
          meta.set("keyRoot", root);
        } else {
          meta.delete("scale");
          meta.delete("keyRoot");
        }
      });
    },

    setBpm(bpm: number) {
      const meta = getMeta(doc);
      const next = readBpm(bpm);
      if (meta.get("bpm") === next) return;
      transact("Change BPM", null, () => meta.set("bpm", next));
    },

    /** Swing, 0–100 % (a knob drag commits once). */
    setSwing(swing: number) {
      const meta = getMeta(doc);
      const next = readNumber(META_FIELDS.swing, swing);
      if ((meta.get("swing") ?? 0) === next) return;
      transact("Change swing", null, () => (next ? meta.set("swing", next) : meta.delete("swing")));
    },

    /** Names an Arrangement track; an empty name goes back to "Track N". */
    renameTrack(track: number, name: string) {
      if (!Number.isInteger(track) || track < 0 || track >= TRACK_COUNT) return;
      const tracks = getTracks(doc);
      const key = String(track);
      const next = cleanTrackName(name);
      if (cleanTrackName(tracks.get(key)) === next) return;
      transact("Rename track", null, () => (next ? tracks.set(key, next) : tracks.delete(key)));
    },
  };
}
