/**
 * Moving to dawble.studio (6 Dec 2026). A browser keeps saved data per address, so what DAWble
 * saved under dawble.pages.dev (device projects, sounds, invite keys, settings) can't be read at
 * dawble.studio. The old address copies it over once, browser to browser:
 *
 * 1. dawble.pages.dev: with nothing to move, or once moved, it redirects to dawble.studio.
 *    Otherwise it shows one button (a browser only lets a page open another tab after a click).
 * 2. The click opens dawble.studio/?move=1, which tells the old tab it is ready (postMessage,
 *    checked by origin and by window).
 * 3. The old tab sends a copy of every `dawble:` setting and database; the new tab adds what it
 *    doesn't have, never overwriting, and says it's done; the old tab remembers and redirects.
 *
 * Sound folders are left behind: they hold a permission to a folder on the computer, which a
 * browser won't hand to another address. They are re-added once.
 */

export interface MoveConfig {
  readonly oldOrigin: string;
  readonly newOrigin: string;
}

const TEST_KEY = "dawble:test:move";
/** Set on the old address once its data has been moved: it redirects from then on. */
export const MOVED_KEY = "dawble:moved";
/** Databases that aren't moved (folder permissions can't cross addresses). */
const LEFT_BEHIND = new Set(["dawble:sound-folders"]);

/** Production: pages.dev → dawble.studio. Development: only when a test sets it. */
export function moveConfig(): MoveConfig | null {
  if (import.meta.env.PROD) return { oldOrigin: "https://dawble.pages.dev", newOrigin: "https://dawble.studio" };
  try {
    const v = JSON.parse(localStorage.getItem(TEST_KEY) ?? "null") as Partial<MoveConfig> | null;
    return typeof v?.oldOrigin === "string" && typeof v.newOrigin === "string" ? { oldOrigin: v.oldOrigin, newOrigin: v.newOrigin } : null;
  } catch {
    return null;
  }
}

/** The same page at the new address. */
export const newAddress = (c: MoveConfig) => c.newOrigin + location.pathname + location.search + location.hash;

const storageKeys = (): string[] => {
  try {
    return Object.keys(localStorage).filter((k) => k.startsWith("dawble:") && k !== MOVED_KEY && !k.startsWith("dawble:test:"));
  } catch {
    return [];
  }
};

async function databaseNames(): Promise<string[] | null> {
  if (typeof indexedDB.databases !== "function") return null; // can't tell: assume there is data
  return (await indexedDB.databases()).flatMap((d) => (d.name?.startsWith("dawble:") ? [d.name] : []));
}

/** Whether this browser has anything worth moving: an invite key, a device project or sounds. */
export async function hasDataToMove(): Promise<boolean> {
  if (storageKeys().some((k) => k.startsWith("dawble:secret:"))) return true;
  const names = await databaseNames();
  return names === null || names.some((n) => !LEFT_BEHIND.has(n));
}

export const folderCount = async () => ((await databaseNames()) ?? []).filter((n) => LEFT_BEHIND.has(n)).length;

// ---------- Copying a database ----------

interface StoreDump {
  readonly name: string;
  readonly keyPath: string | string[] | null;
  readonly autoIncrement: boolean;
  readonly indexes: readonly { name: string; keyPath: string | string[]; unique: boolean; multiEntry: boolean }[];
  readonly keys: IDBValidKey[];
  readonly values: unknown[];
}
interface DatabaseDump {
  readonly name: string;
  readonly version: number;
  readonly stores: readonly StoreDump[];
}
export interface MovePayload {
  readonly storage: Record<string, string>;
  readonly databases: readonly DatabaseDump[];
}

const request = <T>(r: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });

const openExisting = (name: string) =>
  new Promise<IDBDatabase>((resolve, reject) => {
    const r = indexedDB.open(name);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });

async function dumpDatabase(name: string): Promise<DatabaseDump> {
  const db = await openExisting(name);
  try {
    const names = [...db.objectStoreNames];
    const stores: StoreDump[] = [];
    for (const storeName of names) {
      const store = db.transaction(storeName, "readonly").objectStore(storeName);
      const [keys, values] = await Promise.all([request(store.getAllKeys()), request(store.getAll())]);
      stores.push({
        name: storeName,
        keyPath: store.keyPath,
        autoIncrement: store.autoIncrement,
        indexes: [...store.indexNames].map((i) => {
          const index = store.index(i);
          return { name: i, keyPath: index.keyPath, unique: index.unique, multiEntry: index.multiEntry };
        }),
        keys,
        values,
      });
    }
    return { name, version: db.version, stores };
  } finally {
    db.close();
  }
}

/** Everything to move: the `dawble:` settings and every `dawble:` database except folders. */
export async function collect(): Promise<MovePayload> {
  const storage: Record<string, string> = {};
  for (const k of storageKeys()) storage[k] = localStorage.getItem(k) ?? "";
  const names = ((await databaseNames()) ?? ["dawble:local:1", "dawble:samples"]).filter((n) => !LEFT_BEHIND.has(n));
  const databases: DatabaseDump[] = [];
  for (const name of names) {
    try {
      databases.push(await dumpDatabase(name));
    } catch {
      // A database that won't open has nothing we can move.
    }
  }
  return { storage, databases };
}

/** Opens (or creates) a database with at least the dump's stores and indexes. */
function openForRestore(dump: DatabaseDump): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const create = (version?: number) => {
      const r = version === undefined ? indexedDB.open(dump.name) : indexedDB.open(dump.name, version);
      r.onupgradeneeded = () => {
        const db = r.result;
        for (const s of dump.stores) {
          if (db.objectStoreNames.contains(s.name)) continue;
          const store = db.createObjectStore(s.name, { keyPath: s.keyPath ?? undefined, autoIncrement: s.autoIncrement });
          for (const i of s.indexes) store.createIndex(i.name, i.keyPath, { unique: i.unique, multiEntry: i.multiEntry });
        }
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = (e) => {
        // The database here is newer than the one moved: write into the stores it has.
        if (version !== undefined && r.error?.name === "VersionError") {
          e.preventDefault();
          create();
        } else reject(r.error);
      };
    };
    create(Math.max(1, dump.version));
  });
}

/**
 * Adds a moved database to this address without overwriting anything: records whose key is
 * already here are kept as they are. Stores with automatic keys (a device project's edit
 * history) get the moved records appended; Yjs merges histories, so nothing is lost either way.
 * Returns how many records were added.
 */
async function restoreDatabase(dump: DatabaseDump): Promise<number> {
  const db = await openForRestore(dump);
  let added = 0;
  try {
    for (const s of dump.stores) {
      if (!db.objectStoreNames.contains(s.name)) continue;
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(s.name, "readwrite");
        const store = tx.objectStore(s.name);
        const appendOnly = s.autoIncrement && s.keyPath === null;
        s.values.forEach((value, i) => {
          const r = appendOnly ? store.add(value) : s.keyPath === null ? store.add(value, s.keys[i]) : store.add(value);
          r.onsuccess = () => added++;
          r.onerror = (e) => {
            // Already here: keep this address's copy.
            if (r.error?.name === "ConstraintError") e.preventDefault();
          };
        });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
    }
  } finally {
    db.close();
  }
  return added;
}

/** Adds the moved settings and databases here, never overwriting. */
export async function restore(payload: MovePayload): Promise<{ settings: number; records: number }> {
  let settings = 0;
  for (const [k, v] of Object.entries(payload.storage)) {
    if (!k.startsWith("dawble:") || k === MOVED_KEY || k.startsWith("dawble:test:")) continue;
    try {
      if (localStorage.getItem(k) === null) {
        localStorage.setItem(k, v);
        settings++;
      }
    } catch {
      // Storage unavailable here: settings stay behind.
    }
  }
  let records = 0;
  for (const dump of payload.databases) if (dump.name.startsWith("dawble:") && !LEFT_BEHIND.has(dump.name)) records += await restoreDatabase(dump);
  return { settings, records };
}

// ---------- The handshake ----------

export const MESSAGES = { ready: "dawble-move-ready", data: "dawble-move-data", done: "dawble-move-done", failed: "dawble-move-failed" } as const;

/** The new address, opened by the old one with ?move=1: receives the data and adds it here. */
export function receiveMove(c: MoveConfig, onState: (s: "waiting" | "moving" | "done" | "failed", detail?: string) => void) {
  const opener = window.opener as Window | null;
  if (!opener) {
    onState("failed", "This page was opened without the old address.");
    return () => {};
  }
  const onMessage = async (e: MessageEvent) => {
    if (e.origin !== c.oldOrigin || e.source !== opener || e.data?.type !== MESSAGES.data) return;
    onState("moving");
    try {
      await restore(e.data.payload as MovePayload);
      opener.postMessage({ type: MESSAGES.done }, c.oldOrigin);
      onState("done");
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      opener.postMessage({ type: MESSAGES.failed, detail }, c.oldOrigin);
      onState("failed", detail);
    }
  };
  window.addEventListener("message", onMessage);
  opener.postMessage({ type: MESSAGES.ready }, c.oldOrigin);
  return () => window.removeEventListener("message", onMessage);
}

/**
 * The old address, after the click: opens the new one, sends the copy when it says it's ready,
 * and resolves once it says it's done. Must be called from the click itself (window.open).
 */
export function sendMove(c: MoveConfig): Promise<void> {
  const win = window.open(`${c.newOrigin}/?move=1`, "_blank");
  if (!win) return Promise.reject(new Error("The browser blocked the new tab. Allow pop-ups for this page and try again."));
  return new Promise((resolve, reject) => {
    const onMessage = async (e: MessageEvent) => {
      if (e.origin !== c.newOrigin || e.source !== win) return;
      if (e.data?.type === MESSAGES.ready) {
        try {
          win.postMessage({ type: MESSAGES.data, payload: await collect() }, c.newOrigin);
        } catch (err) {
          finish();
          reject(err);
        }
      } else if (e.data?.type === MESSAGES.done) {
        finish();
        try {
          localStorage.setItem(MOVED_KEY, "1");
        } catch {
          // Not remembered: the next visit offers the move again, which adds nothing new.
        }
        resolve();
      } else if (e.data?.type === MESSAGES.failed) {
        finish();
        reject(new Error(String(e.data.detail ?? "The move didn't finish.")));
      }
    };
    const timer = window.setTimeout(() => {
      finish();
      reject(new Error("dawble.studio didn't answer within a minute."));
    }, 60_000);
    const finish = () => {
      window.clearTimeout(timer);
      window.removeEventListener("message", onMessage);
    };
    window.addEventListener("message", onMessage);
  });
}
