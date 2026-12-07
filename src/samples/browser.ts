/**
 * The browser side of the sample store: files and peaks in IndexedDB (one database for every
 * project, since a file's id is its hash), decoding through Web Audio, and the room's sample API
 * (PUT/GET /api/rooms/:id/samples, docs/05-server.md#samples) with the session token.
 */
import { SAMPLE_MAX_BYTES } from "../../shared/audioFile";
import { SAMPLE_MAX_MS } from "../../shared/schema";
import { SampleError, SampleStore, type LocalFiles, type RemoteFiles } from "./store";
import type { AudioLike } from "./peaks";

const DB = "dawble:samples";
const FILES = "files";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(FILES);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

let db: Promise<IDBDatabase> | null = null;
/** The database, opened once; a failed open is tried again next time rather than remembered. */
const database = () =>
  (db ??= openDb().catch((e: unknown) => {
    db = null;
    throw e;
  }));

/**
 * One request in its own transaction. A write resolves only when the transaction has committed
 * (a full disk fails at commit, after the request itself succeeded); an aborted one rejects.
 */
function request<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return database().then(
    (d) =>
      new Promise<T>((resolve, reject) => {
        const tx = d.transaction(FILES, mode);
        const req = run(tx.objectStore(FILES));
        req.onerror = () => reject(req.error);
        if (mode === "readonly") req.onsuccess = () => resolve(req.result);
        else {
          tx.oncomplete = () => resolve(req.result);
          tx.onabort = () => reject(tx.error ?? new Error("The save was aborted"));
          tx.onerror = () => reject(tx.error ?? new Error("The save failed"));
        }
      }),
  );
}

/** Asks the browser once not to clear this site's storage on its own (samples may live only here). */
let persistAsked = false;
const askPersist = () => {
  if (persistAsked) return;
  persistAsked = true;
  void navigator.storage?.persist?.().catch(() => undefined);
};

export const indexedDbFiles: LocalFiles = {
  async get(id) {
    const row = (await request("readonly", (s) => s.get(id))) as { bytes: ArrayBuffer; peaks: ArrayBuffer; energy?: ArrayBuffer } | undefined;
    return row ? {
      bytes: new Uint8Array(row.bytes),
      peaks: new Float32Array(row.peaks),
      energy: row.energy ? new Float32Array(row.energy) : undefined,
    } : undefined;
  },
  async put(id, bytes, peaks, energy) {
    askPersist();
    await request("readwrite", (s) => s.put({ bytes: bytes.slice().buffer, peaks: peaks.slice().buffer, energy: energy?.slice().buffer }, id));
  },
};

/** Decodes at 48 kHz; playback resamples to the device rate. */
let decoder: OfflineAudioContext | null = null;
let decodeQueue = Promise.resolve();

/** The media element reads duration without allocating a full decoded AudioBuffer. */
export function audioDuration(file: Blob): Promise<number> {
  return new Promise((resolve, reject) => {
    const player = new Audio();
    const url = URL.createObjectURL(file);
    const finish = () => {
      clearTimeout(timeout);
      player.onloadedmetadata = player.onerror = null;
      player.removeAttribute("src");
      player.load();
      URL.revokeObjectURL(url);
    };
    const fail = () => {
      finish();
      reject(new SampleError("Couldn't read audio duration"));
    };
    const timeout = setTimeout(fail, 5000);
    player.onloadedmetadata = () => {
      const duration = player.duration;
      finish();
      resolve(duration);
    };
    player.onerror = fail;
    player.preload = "metadata";
    player.src = url;
  });
}

export function decodeAudio(bytes: Uint8Array): Promise<AudioLike> {
  if (bytes.byteLength > SAMPLE_MAX_BYTES) return Promise.reject(new SampleError("File over 10 MB"));
  const task = decodeQueue.then(async () => {
    const buffer = bytes.slice().buffer;
    const duration = await audioDuration(new Blob([buffer]));
    if (!Number.isFinite(duration) || duration * 1000 > SAMPLE_MAX_MS) throw new SampleError("Audio over 10 minutes");
    decoder ??= new OfflineAudioContext(2, 1, 48000);
    return decoder.decodeAudioData(buffer);
  });
  decodeQueue = task.then(() => undefined, () => undefined);
  return task;
}

/** A room's sample API, authorised with its session token. */
export function roomFiles(roomId: string, token: (() => Promise<string>) & { fresh?: () => Promise<string> }): RemoteFiles {
  /** A request with the session token; on a 401 (the token ran out), once more with a new one. */
  const authed = async (input: string, init: RequestInit = {}) => {
    const send = async (t: string) => fetch(input, { ...init, headers: { ...(init.headers ?? {}), Authorization: `Bearer ${t}` } });
    const res = await send(await token());
    return res.status === 401 && token.fresh ? send(await token.fresh()) : res;
  };
  const url = (id?: string) => `/api/rooms/${encodeURIComponent(roomId)}/samples${id ? `/${id}` : ""}`;
  return {
    async upload(_id, bytes) {
      const res = await authed(url(), { method: "PUT", body: bytes.slice() });
      if (!res.ok) throw new Error(`upload failed: ${res.status}`);
    },
    async download(id) {
      const res = await authed(url(id));
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`download failed: ${res.status}`);
      return new Uint8Array(await res.arrayBuffer());
    },
  };
}

/** The store every part of the app uses. The studio sets its room when a shared project opens. */
export const samples = new SampleStore(indexedDbFiles, decodeAudio);
