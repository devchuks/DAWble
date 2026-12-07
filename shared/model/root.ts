/**
 * What every shared root map provides. The registry in `index.ts` lists them all; the server
 * repair, per-person undo, the snapshot store and `readProject` loop over it, so a new root is
 * one new file plus one line in the registry. See docs/03-data-model.md#model-tables.
 */
import type * as Y from "yjs";
import type { ProjectSnapshot } from "../doc";

export interface RepairContext {
  readonly doc: Y.Doc;
  /** Server time, for bin times. */
  readonly now: number;
  /** Records a fix (logged by the server, checked by tests). */
  readonly fix: (what: string) => void;
}

export interface RootSpec {
  /** The root map's name in the Y.Doc. */
  readonly name: string;
  /**
   * How changes arrive: "flat" = keys of the root map change (meta, channels, clips, tracks);
   * "deep" = nested maps change (patterns).
   */
  readonly observe: "flat" | "deep";
  /**
   * May undo delete this key? `path` leads from the root map to the map holding `key`. Only
   * values whose absence is harmless (a default applies, or the thing simply goes) may be.
   */
  readonly undoMayDelete: (path: readonly string[], key: string) => boolean;
  /**
   * This root's part of the snapshot. With `previous` and the keys `touched` since, a reader can
   * reuse unchanged objects so React components that read them don't re-render.
   */
  readonly read: (
    map: Y.Map<unknown>,
    previous: Partial<ProjectSnapshot> | undefined,
    touched: ReadonlySet<string> | "all",
  ) => Partial<ProjectSnapshot>;
  /** Server repair: fixes anything invalid with writes; a valid root produces none. */
  readonly repair: (map: Y.Map<unknown>, ctx: RepairContext) => void;
  /**
   * For a flat root whose objects span several keys and are binned rather than erased
   * (channels). Undoing an object's creation bins it instead of deleting its keys, so whatever
   * a partner made that points at it (notes on a channel) stays valid; redo takes it out.
   */
  readonly creation?: CreationRule;
}

export interface CreationRule {
  /** The object a newly added key creates (`"1234.inst"` → `"1234"`), or null. */
  readonly createdBy: (key: string) => string | null;
  /** The object a key belongs to, or null. Keys of an object made in the same step aren't undone one by one. */
  readonly ownerOf: (key: string) => string | null;
  /** Bins the object. False when it can't be: already binned, or it must stay (the last live channel). */
  readonly bin: (map: Y.Map<unknown>, id: string, now: number) => boolean;
  /** Takes the object out of the bin. False when it isn't in the bin. */
  readonly unbin: (map: Y.Map<unknown>, id: string) => boolean;
}

/**
 * A field that points at something in another root (docs/03-data-model.md#references). The
 * server repair applies every rule after all field fixes, repeating until nothing changes.
 */
export interface ReferenceRule {
  /** The pointing field, as `root.field` ("notes.ch"). */
  readonly from: string;
  /** The root it points into. */
  readonly to: string;
  /**
   * mandatory: the owner can't exist without the target, so repair removes the owner.
   * optional: repair clears the field and keeps the owner.
   * A target in the bin still exists (it can be restored), so nothing pointing at it changes.
   */
  readonly kind: "mandatory" | "optional";
  /** Fixes every broken reference of this kind with writes; a valid document produces none. */
  readonly enforce: (ctx: RepairContext) => void;
}

/** Applies a field's repair to one key of a map. */
export function applyRepair(
  map: Y.Map<unknown>,
  key: string,
  repair: { action: "keep" } | { action: "set"; value: unknown } | { action: "delete" },
  fix: (what: string) => void,
  label: string,
) {
  if (repair.action === "set") {
    map.set(key, repair.value);
    fix(`${label} clamped`);
  } else if (repair.action === "delete") {
    map.delete(key);
    fix(`${label} removed`);
  }
}
