/** Directory handles are stored separately from project samples. */
export interface SoundDirectory extends FileSystemDirectoryHandle {
  queryPermission?(): Promise<PermissionState>;
  requestPermission?(): Promise<PermissionState>;
}

export interface SoundFolder {
  readonly id: string;
  readonly handle: SoundDirectory;
}

export interface FolderListing {
  readonly folders: SoundDirectory[];
  readonly files: FileSystemFileHandle[];
  readonly truncated: boolean;
}

const DB = "dawble:sound-folders";
const FOLDERS = "folders";
const AUDIO = /\.(wav|mp3|ogg|flac|aiff?)$/i;
export const FOLDER_ENTRY_LIMIT = 20_000;

function folderRequest<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(FOLDERS, { keyPath: "id" });
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(FOLDERS, mode);
      tx.onabort = () => {
        db.close();
        reject(tx.error);
      };
      try {
        const request = run(tx.objectStore(FOLDERS));
        tx.oncomplete = () => {
          db.close();
          resolve(request.result);
        };
      } catch (error) {
        db.close();
        reject(error);
      }
    };
  });
}

export const savedSoundFolders = () => folderRequest<SoundFolder[]>("readonly", (store) => store.getAll());
export const saveSoundFolder = (folder: SoundFolder) => folderRequest("readwrite", (store) => store.put(folder));
/** Takes a folder off the browser's list (the folder itself is untouched). */
export const forgetSoundFolder = (id: string) => folderRequest("readwrite", (store) => store.delete(id));

/** Reads the names and handles in one directory. File contents are opened on preview or drop. */
export async function listSoundFolder(dir: SoundDirectory): Promise<FolderListing> {
  const folders: SoundDirectory[] = [];
  const files: FileSystemFileHandle[] = [];
  let entries = 0;
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
  const byName = (a: { name: string }, b: { name: string }) => collator.compare(a.name, b.name);
  for await (const entry of dir.values()) {
    entries++;
    if (entries > FOLDER_ENTRY_LIMIT) break;
    if (entry.kind === "directory") folders.push(entry);
    else if (AUDIO.test(entry.name)) files.push(entry);
  }
  return { folders: folders.sort(byName), files: files.sort(byName), truncated: entries > FOLDER_ENTRY_LIMIT };
}
