/**
 * Per-person undo/redo, written as ordinary edits.
 *
 * Why not Y.UndoManager: when two people change the same value at the same instant and the
 * winner then undoes, Y.UndoManager deletes the winner's value but refuses to restore the
 * older one, leaving the key empty: a note vanishes, a pattern loses its length. Our fuzz
 * test found this (shared/conflicts.test.ts, "undo never empties a value").
 *
 * Rules:
 * - Only transactions whose origin is a LOCAL edit are recorded; one transaction = one step.
 * - Undo writes back the value you saw before your edit, but only where the current value is
 *   still the one you wrote. Anything your partner has changed since is left alone.
 * - If nothing in a step can be undone, the next older step is tried (one Ctrl+Z always does
 *   something if anything can be done).
 * - Undoing "new pattern" or "add channel" moves it to the bin; it never destroys one, so a
 *   partner's notes or clips that point at it stay valid (docs/03-data-model.md#references).
 * - Undo/redo writes use the UNDO origin and never become new steps themselves.
 */
import * as Y from "yjs";
import { getPatterns, isLocalOrigin, isNewerSchema, originLabel, UNDO } from "./doc";
import { ROOT_SPECS, rootSpec } from "./model";
import { sampleUses } from "./model/samples";

/** A root map's name (the registry in `shared/model/` lists them). */
type Root = string;

interface FieldChange {
  readonly kind: "field";
  readonly root: Root;
  /** Keys from the root map to the map that holds `key`. */
  readonly path: readonly string[];
  readonly key: string;
  /** `undefined` means the key did not exist. */
  readonly before: unknown;
  readonly after: unknown;
}

interface PatternCreated {
  readonly kind: "patternCreated";
  readonly patternId: string;
}

/** An object of a flat root made of several keys (a channel), created in this step. */
interface ObjectCreated {
  readonly kind: "created";
  readonly root: Root;
  readonly id: string;
}

type Change = FieldChange | PatternCreated | ObjectCreated;

export interface UndoStep {
  readonly label: string;
  readonly patternId: string | null;
  readonly changes: readonly Change[];
}

export type UndoListener = (event: { type: "undo" | "redo"; step: UndoStep }) => void;

const MAX_STEPS = 200;
/**
 * The most changes the undo history keeps across all its steps (cross-check finding 36: capped by
 * steps only, 200 moves of 4,096 notes kept 1.6 million before-and-after values, hundreds of MB).
 * Past it the oldest steps go; the newest step is always kept, however big. About 25 MB of note
 * values at most.
 */
export const MAX_UNDO_CHANGES = 100_000;

/** Where undo may delete a key: each root says (`undoMayDelete` in `shared/model/`). */
const isDeletable = (c: FieldChange) => rootSpec(c.root)?.undoMayDelete(c.path, c.key) ?? false;

/**
 * A pattern's `deleted` time is rewritten by the server with its own clock (so the 30-day bin
 * can't be gamed), which made undo think someone else had changed it and skip it: undoing a
 * delete never restored the pattern in a shared project (found by a two-browser test, 27 Nov
 * 2026). For that field, "in the bin" matches "in the bin", whatever the time.
 */
function sameBinState(change: FieldChange, current: unknown, expected: unknown): boolean {
  return (
    change.root === "patterns" &&
    change.path.length === 1 &&
    change.key === "deleted" &&
    typeof current === "number" &&
    typeof expected === "number"
  );
}

function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (a instanceof Y.AbstractType || b instanceof Y.AbstractType) return false;
  const ka = Object.keys(a as object);
  const kb = Object.keys(b as object);
  return (
    ka.length === kb.length &&
    ka.every((k) => equal((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
  );
}

export function createUndoManager(doc: Y.Doc, now: () => number = () => Date.now()) {
  const patterns = getPatterns(doc);
  /** Every flat root (meta, channels, clips, tracks…): each key is a field with path []. */
  const flat = new Map(ROOT_SPECS.filter((r) => r.observe === "flat").map((r) => [r.name, doc.getMap<unknown>(r.name)]));
  const undoStack: UndoStep[] = [];
  const redoStack: UndoStep[] = [];
  const listeners = new Set<UndoListener>();
  let pending: { tr: Y.Transaction; changes: Change[] } | null = null;

  const collect = (tr: Y.Transaction) => {
    if (!isLocalOrigin(tr.origin)) return null;
    if (!pending || pending.tr !== tr) pending = { tr, changes: [] };
    return pending.changes;
  };

  const onFlat = (root: Root, map: Y.Map<unknown>) => (event: Y.YMapEvent<unknown>, tr: Y.Transaction) => {
    const changes = collect(tr);
    if (!changes) return;
    const creation = rootSpec(root)?.creation;
    const created = new Set<string>();
    if (creation)
      event.changes.keys.forEach((change, key) => {
        const id = change.action === "add" ? creation.createdBy(key) : null;
        if (id === null || created.has(id)) return;
        created.add(id);
        changes.push({ kind: "created", root, id });
      });
    event.changes.keys.forEach((change, key) => {
      const owner = creation?.ownerOf(key);
      if (owner != null && created.has(owner)) return; // part of an object made in this step
      changes.push({ kind: "field", root, path: [], key, before: change.oldValue, after: map.get(key) });
    });
  };
  const flatObservers = [...flat].map(([root, map]) => [map, onFlat(root, map)] as const);

  const onPatterns = (events: Y.YEvent<Y.Map<unknown>>[], tr: Y.Transaction) => {
    const changes = collect(tr);
    if (!changes) return;
    const created = new Set<string>();
    for (const event of events) {
      if (event.target !== patterns) continue;
      event.changes.keys.forEach((change, key) => {
        if (change.action === "add" && patterns.get(key) instanceof Y.Map) {
          created.add(key);
          changes.push({ kind: "patternCreated", patternId: key });
        }
      });
    }
    for (const event of events) {
      if (event.target === patterns || !(event instanceof Y.YMapEvent)) continue;
      const path = event.path.map(String);
      if (created.has(path[0] ?? "")) continue; // fields of a pattern made in this same step
      const target = event.target as Y.Map<unknown>;
      event.changes.keys.forEach((change, key) => {
        changes.push({ kind: "field", root: "patterns", path, key, before: change.oldValue, after: target.get(key) });
      });
    }
  };

  const onAfterTransaction = (tr: Y.Transaction) => {
    if (tr.origin === UNDO) return;
    if (!pending || pending.tr !== tr) return;
    const { changes } = pending;
    pending = null;
    if (!changes.length) return;
    const label = originLabel(tr.origin);
    undoStack.push({ label: label.label, patternId: label.patternId, changes });
    redoStack.length = 0;
    let total = undoStack.reduce((n, step) => n + step.changes.length, 0);
    while (undoStack.length > 1 && (undoStack.length > MAX_STEPS || total > MAX_UNDO_CHANGES)) total -= undoStack.shift()!.changes.length;
  };

  patterns.observeDeep(onPatterns);
  for (const [map, handler] of flatObservers) map.observe(handler);
  doc.on("afterTransaction", onAfterTransaction);

  const resolve = (change: FieldChange): Y.Map<unknown> | undefined => {
    let map: Y.Map<unknown> | undefined = change.root === "patterns" ? patterns : flat.get(change.root);
    for (const key of change.path) {
      const next: unknown = map?.get(key);
      map = next instanceof Y.Map ? (next as Y.Map<unknown>) : undefined;
    }
    return map;
  };

  /** Applies one step in one direction. Returns how many changes were actually written. */
  const apply = (step: UndoStep, direction: "undo" | "redo"): number => {
    let applied = 0;
    const sampleDeletes: FieldChange[] = [];
    doc.transact(() => {
      for (const change of [...step.changes].reverse()) {
        if (change.kind === "patternCreated") {
          const pattern = patterns.get(change.patternId);
          if (!(pattern instanceof Y.Map)) continue;
          const deleted = pattern.get("deleted");
          if (direction === "undo" && deleted === null) pattern.set("deleted", now());
          else if (direction === "redo" && deleted !== null) pattern.set("deleted", null);
          else continue;
          applied++;
          continue;
        }
        if (change.kind === "created") {
          const map = flat.get(change.root);
          const creation = rootSpec(change.root)?.creation;
          if (!map || !creation) continue;
          const done = direction === "undo" ? creation.bin(map, change.id, now()) : creation.unbin(map, change.id);
          if (done) applied++;
          continue;
        }
        const map = resolve(change);
        if (!map) continue;
        const [expected, target] =
          direction === "undo" ? [change.after, change.before] : [change.before, change.after];
        if (!equal(map.get(change.key), expected) && !sameBinState(change, map.get(change.key), expected)) continue; // changed by someone else since
        if (target === undefined) {
          // Only notes, clips and channel settings may be removed by undo. A pattern or project
          // setting that was briefly missing when you edited it (an update still on its way)
          // must not be deleted.
          if (!isDeletable(change)) {
            if (direction === "redo" && change.root === "samples") sampleDeletes.push(change);
            continue;
          }
          map.delete(change.key);
        } else map.set(change.key, target);
        applied++;
      }
      // Redo an explicit removal after its linked edits. Keep the file listed if a partner now
      // uses it, even if those references were not part of the original delete.
      for (const change of sampleDeletes) {
        const used = sampleUses(doc, change.key);
        const map = flat.get("samples")!;
        if (used.channels.length || used.clips.length || !equal(map.get(change.key), change.before)) continue;
        map.delete(change.key);
        applied++;
      }
    }, UNDO);
    return applied;
  };

  const move = (from: UndoStep[], to: UndoStep[], direction: "undo" | "redo") => {
    // A project saved by a newer version is read-only here (see isNewerSchema); keep the steps.
    if (isNewerSchema(doc)) return null;
    while (from.length) {
      const step = from.pop()!;
      const applied = apply(step, direction);
      if (applied > 0) {
        to.push(step);
        listeners.forEach((l) => l({ type: direction, step }));
        return step;
      }
    }
    return null;
  };

  return {
    undo: () => move(undoStack, redoStack, "undo"),
    redo: () => move(redoStack, undoStack, "redo"),
    get undoDepth() {
      return undoStack.length;
    },
    get redoDepth() {
      return redoStack.length;
    },
    clear() {
      undoStack.length = 0;
      redoStack.length = 0;
    },
    onChange(listener: UndoListener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    destroy() {
      patterns.unobserveDeep(onPatterns);
      for (const [map, handler] of flatObservers) map.unobserve(handler);
      doc.off("afterTransaction", onAfterTransaction);
      listeners.clear();
    },
  };
}

export type UndoManager = ReturnType<typeof createUndoManager>;
