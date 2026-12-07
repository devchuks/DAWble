/**
 * The sound browser's folders: a nested tree from file paths ("Drums/808s/808 long.wav"), and
 * which folders are open. Pure, so it is unit-tested (browserTree.test.ts).
 */

export interface TreeFile<T> {
  readonly kind: "file";
  /** The whole path, unique in the tree. */
  readonly key: string;
  readonly name: string;
  readonly item: T;
}

export interface TreeFolder<T> {
  readonly kind: "folder";
  /** The folder's path, unique in the tree ("Drums/808s"). */
  readonly key: string;
  readonly name: string;
  readonly depth: number;
  readonly folders: TreeFolder<T>[];
  readonly files: TreeFile<T>[];
  /** Files in this folder and every folder inside it. */
  count: number;
}

/** Folders first, then files, each by name as a person reads it ("808 2" before "808 10", "Kick" before "Kick long"). */
const bare = (name: string) => name.replace(/\.[a-z0-9]{2,4}$/i, "");
const byName = (a: { name: string }, b: { name: string }) =>
  bare(a.name).localeCompare(bare(b.name), undefined, { numeric: true, sensitivity: "base" });

/**
 * Builds the tree under a root folder named `root` (key `prefix`), from items with a path each.
 * Empty path segments are ignored ("a//b.wav" is "a/b.wav").
 */
export function buildTree<T>(root: string, prefix: string, items: readonly T[], pathOf: (item: T) => string): TreeFolder<T> {
  const top: TreeFolder<T> = { kind: "folder", key: prefix, name: root, depth: 0, folders: [], files: [], count: 0 };
  for (const item of items) {
    const parts = pathOf(item).split("/").filter(Boolean);
    const name = parts.pop();
    if (!name) continue;
    let at = top;
    at.count++;
    for (const part of parts) {
      let next = at.folders.find((f) => f.name === part);
      if (!next) {
        next = { kind: "folder", key: `${at.key}/${part}`, name: part, depth: at.depth + 1, folders: [], files: [], count: 0 };
        at.folders.push(next);
      }
      at = next;
      at.count++;
    }
    at.files.push({ kind: "file", key: `${at.key}/${name}`, name, item });
  }
  const sort = (f: TreeFolder<T>) => {
    f.folders.sort(byName);
    f.files.sort(byName);
    f.folders.forEach(sort);
  };
  sort(top);
  return top;
}

/**
 * Whether a folder shows open: what you chose, else open when searching (so matches show) or when
 * it is at most `openDepth` deep.
 */
export const isOpen = (chosen: ReadonlyMap<string, boolean>, folder: { key: string; depth: number }, searching: boolean, openDepth: number) =>
  searching ? true : (chosen.get(folder.key) ?? folder.depth <= openDepth);
