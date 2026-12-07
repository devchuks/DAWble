/**
 * Restoring a backup (cross-check finding 7). The backup's state is written into the live document
 * as one ordinary edit: every root map is made equal to the backup's, key by key. It isn't a
 * rewind, so no browser's older copy can undo it when it reconnects (Yjs merges that copy under
 * the restore), and partners see the restore arrive like any other change.
 */
import * as Y from "yjs";
import { ROOT_SPECS } from "./model";

const sameJson = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

/** Makes `target` hold what `source` holds, nested maps included; untouched keys stay as they are. */
function copyMap(target: Y.Map<unknown>, source: Y.Map<unknown>) {
  for (const key of [...target.keys()]) if (!source.has(key)) target.delete(key);
  for (const [key, value] of source.entries()) {
    if (value instanceof Y.Map) {
      let inner = target.get(key);
      if (!(inner instanceof Y.Map)) {
        inner = new Y.Map<unknown>();
        target.set(key, inner);
      }
      copyMap(inner as Y.Map<unknown>, value);
    } else if (!sameJson(target.get(key), value)) {
      target.set(key, value);
    }
  }
}

/** Writes the project stored in `update` (a full Yjs state) into `doc`, as one transaction. */
export function restoreInto(doc: Y.Doc, update: Uint8Array, origin: unknown) {
  const backup = new Y.Doc();
  Y.applyUpdate(backup, update);
  doc.transact(() => {
    for (const root of ROOT_SPECS) copyMap(doc.getMap(root.name), backup.getMap(root.name));
  }, origin);
  backup.destroy();
}
