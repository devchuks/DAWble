/**
 * Server-side repair (docs/05-server.md#repair-rules). Yjs can't reject an update without
 * leaving the sender permanently out of sync, so the server applies everything and then fixes
 * anything invalid with SERVER-origin writes. A valid document produces no writes at all.
 * Browsers never run this: two browsers "fixing" the same value would fight.
 *
 * Each root's rules live with that root in `shared/model/`; this runs them in order, then the
 * reference rules (`shared/model/references.ts`) until nothing changes, since removing one thing
 * can leave another pointing at nothing.
 */
import * as Y from "yjs";
import { SERVER } from "./doc";
import { REFERENCE_RULES, ROOT_NAMES, ROOT_SPECS } from "./model";
import { SCHEMA_VERSION } from "./schema";

/** Reference rules remove invalid links or derive them from their source, until they settle. */
const MAX_REFERENCE_ROUNDS = 8;

export function repairDoc(doc: Y.Doc, now: number): string[] {
  const fixes: string[] = [];
  const fix = (what: string) => fixes.push(what);
  // A project saved by a newer version of DAWble (this server is an older deploy, after a rollback)
  // is left exactly as it is: repairing it by this version's rules would delete the newer fields
  // from every room on the first edit (cross-check finding 35).
  const stored = doc.getMap("meta").get("schemaVersion");
  if (typeof stored === "number" && stored > SCHEMA_VERSION) return fixes;
  doc.transact((tr) => {
    // Unknown root types: empty them (Yjs can't remove a root type). A root that first arrives in
    // an update is neither a Y.Map nor a Y.Array yet (Yjs keeps it as a plain AbstractType until
    // someone asks for it by type), so its items are deleted directly: keyed entries and list
    // items both. (Before 28 Nov 2026 such roots were never cleared: cross-check finding 32.)
    for (const [name, type] of doc.share) {
      if (ROOT_NAMES.has(name)) continue;
      let removed = false;
      for (const item of type._map.values())
        if (!item.deleted) {
          item.delete(tr);
          removed = true;
        }
      for (let item = type._start; item; item = item.right)
        if (!item.deleted) {
          item.delete(tr);
          removed = true;
        }
      if (removed) fix(`cleared unknown root "${name}"`);
    }
    for (const root of ROOT_SPECS) root.repair(doc.getMap(root.name), { doc, now, fix });
    for (let round = 0; round < MAX_REFERENCE_ROUNDS; round++) {
      const before = fixes.length;
      for (const rule of REFERENCE_RULES) rule.enforce({ doc, now, fix });
      if (fixes.length === before) break;
    }
  }, SERVER);
  return fixes;
}
