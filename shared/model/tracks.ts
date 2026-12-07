/** `tracks`: Arrangement track names, `"{track}"` → name. A missing key shows "Track N". */
import { parseTrackKey, readTrackNames } from "../sanitize";
import { repairValue } from "./fields";
import { TRACK_NAME_SPEC } from "./specs";
import { applyRepair, type RootSpec } from "./root";

export const tracksRoot: RootSpec = {
  name: "tracks",
  observe: "flat",
  undoMayDelete: () => true,
  read: (map) => ({ trackNames: readTrackNames(map.entries()) }),
  repair(map, { fix }) {
    for (const [key, value] of [...map.entries()]) {
      if (parseTrackKey(key) === null) {
        map.delete(key);
        fix(`tracks.${key} removed`);
        continue;
      }
      applyRepair(map, key, repairValue(TRACK_NAME_SPEC, value), fix, `tracks.${key}`);
    }
  },
};
