/** `meta`: project settings (schema version, tempo, key). */
import type * as Y from "yjs";
import { SCHEMA_VERSION, isScaleId, type ProjectKey } from "../schema";
import { cleanText, readNumber, repairValue } from "./fields";
import { META_FIELDS } from "./specs";
import { applyRepair, type RootSpec } from "./root";

const KEYS = new Set(Object.keys(META_FIELDS));

/** The project's key from `meta.keyRoot` and `meta.scale`; null when no scale is chosen. */
export function readProjectKey(root: unknown, scale: unknown): ProjectKey | null {
  if (!isScaleId(scale)) return null;
  return { root: Number.isInteger(root) && (root as number) >= 0 && (root as number) <= 11 ? (root as number) : 0, scale };
}

export const metaRoot: RootSpec = {
  name: "meta",
  observe: "flat",
  // Clearing the key goes back to "no key", and no swing is the default; tempo and version are never deleted.
  undoMayDelete: (_path, key) => key === "scale" || key === "keyRoot" || key === "swing" || key === "projectName",
  read(map, previous) {
    const schemaVersion = map.get("schemaVersion");
    const key = readProjectKey(map.get("keyRoot"), map.get("scale"));
    const before = previous?.key;
    return {
      schemaVersion: typeof schemaVersion === "number" ? schemaVersion : 0,
      projectName: cleanText(map.get("projectName"), META_FIELDS.projectName.max) || null,
      bpm: readNumber(META_FIELDS.bpm, map.get("bpm")),
      swing: readNumber(META_FIELDS.swing, map.get("swing")),
      // The same object while unchanged, so the Piano Roll doesn't redraw on every tempo change.
      key: before !== undefined && before?.root === key?.root && before?.scale === key?.scale ? before : key,
    };
  },
  repair(map: Y.Map<unknown>, { fix }) {
    for (const key of [...map.keys()])
      if (!KEYS.has(key)) {
        map.delete(key);
        fix(`meta.${key} removed`);
      }
    // Raised, never lowered: a project saved by a newer version keeps its number (finding 35).
    const stored = map.get("schemaVersion");
    if (typeof stored !== "number" || !Number.isFinite(stored) || stored < SCHEMA_VERSION) {
      map.set("schemaVersion", SCHEMA_VERSION);
      fix("schemaVersion set");
    }
    // The key: a known scale with a root 0–11, or neither.
    const scale = map.get("scale");
    if (scale !== undefined && !isScaleId(scale)) {
      map.delete("scale");
      map.delete("keyRoot");
      fix("scale removed");
    } else if (scale === undefined && map.get("keyRoot") !== undefined) {
      map.delete("keyRoot");
      fix("keyRoot without a scale removed");
    } else if (scale !== undefined) {
      const r = repairValue(META_FIELDS.keyRoot, map.get("keyRoot"));
      if (r.action !== "keep") {
        map.set("keyRoot", r.action === "set" ? r.value : 0);
        fix("keyRoot fixed");
      }
    }
    applyRepair(map, "bpm", repairValue(META_FIELDS.bpm, map.get("bpm")), fix, "bpm");
    if (map.has("projectName")) applyRepair(map, "projectName", repairValue(META_FIELDS.projectName, map.get("projectName")), fix, "projectName");
    if (map.has("swing")) applyRepair(map, "swing", repairValue(META_FIELDS.swing, map.get("swing")), fix, "swing");
  },
};
