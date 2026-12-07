/**
 * Opening a project (docs/04-collaboration.md#joining-and-connecting-browser-side).
 *
 * Shared room: session token → local copy (IndexedDB, named with the room's epoch) → sync
 * provider → presence. The local copy opens instantly and keeps working offline.
 * Device project (M0): local only, no server.
 *
 * Created once per project at module level, not inside React effects: StrictMode runs
 * effects twice in development, which would open two sockets and show partners a ghost.
 */
import * as Y from "yjs";
import { nanoid } from "nanoid";
import { IndexeddbPersistence, clearDocument, storeState } from "y-indexeddb";
import YProvider from "y-partyserver/provider";
import { getPatterns, purgeBin, seedProject, SYSTEM } from "../../shared/doc";
import { createCommands, type Commands } from "../../shared/commands";
import { createUndoManager, type UndoManager } from "../../shared/undo";
import { ProjectStore } from "./store";
import { PresenceClient } from "./presence";
import { inviteLink, rotateSecret, secretOf, SessionError, startSession, takeSecretFromUrl, tokenSource } from "./session";
import { loadIdentity, type Identity } from "./identity";
import type { ConnectionState } from "../ui/StatusControls";

export interface Room {
  readonly roomId: string;
  readonly presence: PresenceClient;
  readonly connection: ConnectionStore;
  readonly provider: YProvider;
  /** A current session token (renewed before it expires), for the room's HTTP API (samples). */
  readonly token: () => Promise<string>;
  /** Makes a new invite link: the old one stops working and everyone on it is disconnected. Returns the new link. */
  readonly rotateLink: () => Promise<string>;
}

export interface Project {
  readonly doc: Y.Doc;
  readonly store: ProjectStore;
  readonly commands: Commands;
  readonly undo: UndoManager;
  /** Present for shared projects; absent for the project saved only on this device. */
  readonly room?: Room;
}

/** Close codes from worker/room.ts. */
const CLOSE_INVALID = 4400;
/** The server's close code for a token of an invite link that was replaced (worker/room.ts). */
const CLOSE_LINK_CHANGED = 4401;

/** Window event sent when this device stopped saving the project (the studio offers Reload). */
export const LOCAL_SAVE_FAILED = "dawble:local-save-failed";

/**
 * y-indexeddb saves each update from inside Yjs's update event with no try/catch. If its database
 * connection has been closed (another tab cleared it, site data cleared, a sleeping iPad), that
 * throw lands inside Yjs's transaction clean-up and freezes every later edit: nothing drawn, sent
 * or saved, while the status still says Synced (cross-check finding 37). The listener is wrapped so
 * a failed save is only a failed save, and the studio says so once.
 */
export function guardLocalSaves(doc: Y.Doc, persistence: IndexeddbPersistence) {
  const p = persistence as unknown as { _storeUpdate: (update: Uint8Array, origin: unknown) => void };
  const save = p._storeUpdate;
  let failed = false;
  const guarded = (update: Uint8Array, origin: unknown) => {
    try {
      save(update, origin);
    } catch {
      if (failed) return;
      failed = true;
      if (typeof window !== "undefined") window.dispatchEvent(new Event(LOCAL_SAVE_FAILED));
    }
  };
  doc.off("update", save);
  doc.on("update", guarded);
  // destroy() removes the listener by this property.
  p._storeUpdate = guarded;
}

/** True once a project had to open without this device's storage (the studio says so). */
export let localSavingOff = false;

/** How long to wait for this browser's storage before giving up on it (finding 44). */
const STORAGE_WAIT_MS = 8_000;
export class StorageUnavailable extends Error {}

/**
 * This device's copy of a document. y-indexeddb's "synced" promise never settles when the
 * database can't open (site storage blocked, a broken store), so the page used to spin on
 * "Opening project…" for ever (cross-check finding 44). It now gives up after 8 s with
 * StorageUnavailable; a shared project then carries on from the server alone.
 */
async function openLocalCopy(name: string) {
  const doc = new Y.Doc();
  const persistence = new IndexeddbPersistence(name, doc);
  guardLocalSaves(doc, persistence);
  const opened = await Promise.race([
    persistence.whenSynced.then(() => true),
    new Promise<false>((resolve) => setTimeout(() => resolve(false), STORAGE_WAIT_MS)),
  ]);
  if (!opened) {
    void persistence.destroy().catch(() => undefined);
    throw new StorageUnavailable("this browser's storage didn't open");
  }
  // y-indexeddb appends the whole document on every load (issue #31); compact once.
  await storeState(persistence, true);
  return { doc, persistence };
}

// ---------- Project saved on this device only (M0) ----------

export const DEVICE_DB = "dawble:local:1";
let device: Promise<Project> | null = null;

/**
 * Development only: the editors' browser tests start new device projects with the five built-in
 * channels alone (`dawble:test:fiveChannels`), the layout their measurements were written for.
 * Real projects always get the template (shared/doc.ts TEMPLATE_CHANNELS).
 */
const fiveChannelsForTests = () => {
  try {
    return import.meta.env.DEV && localStorage.getItem("dawble:test:fiveChannels") === "1";
  } catch {
    return false;
  }
};

export function openDeviceProject(): Promise<Project> {
  device ??= (async () => {
    const { doc } = await openLocalCopy(DEVICE_DB);
    if (getPatterns(doc).size === 0) seedProject(doc, nanoid(), Date.now(), { template: !fiveChannelsForTests() });
    purgeBin(doc, Date.now(), SYSTEM);
    // Credited to this browser's person, if they have set a name (see shared/commands/types.ts `author`).
    return { doc, store: new ProjectStore(doc), commands: createCommands(doc, { author: () => loadIdentity()?.id ?? null, onLimit }), undo: createUndoManager(doc) };
  })();
  return device;
}

/**
 * The demo project: this browser's own copy, saved like the device project but in its own
 * database, so editing it never touches the visitor's other work. Filled from `content` (the
 * bundled project file) the first time, or after Start over.
 */
export const DEMO_DB = "dawble:demo:3";
let demo: Promise<Project> | null = null;
export function openDemoProject(content: () => Promise<Uint8Array>): Promise<Project> {
  demo ??= (async () => {
    const { doc } = await openLocalCopy(DEMO_DB);
    if (getPatterns(doc).size === 0) Y.applyUpdate(doc, await content(), SYSTEM);
    return { doc, store: new ProjectStore(doc), commands: createCommands(doc, { author: () => loadIdentity()?.id ?? null, onLimit }), undo: createUndoManager(doc) };
  })();
  demo.catch(() => {
    demo = null;
  });
  return demo;
}

/** Deletes this browser's copy of the demo, so the next open starts from the original. */
export async function resetDemoProject() {
  const open = demo;
  demo = null;
  const project = await open?.catch(() => null);
  project?.doc.destroy();
  await new Promise<void>((resolve) => {
    const req = indexedDB.deleteDatabase(DEMO_DB);
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
  });
}

/** Whether a device project with content exists, without creating one. */
export async function deviceProjectUpdate(): Promise<Uint8Array | null> {
  const { doc, persistence } = await openLocalCopy(DEVICE_DB);
  const update = getPatterns(doc).size ? Y.encodeStateAsUpdate(doc) : null;
  await persistence.destroy();
  return update;
}

// ---------- Shared rooms ----------

/**
 * Open rooms, kept across development hot reloads (import.meta.hot.data): reloading this file, or
 * one it imports, used to open each room a second time while the first connection and presence
 * stayed alive, so a partner saw you twice and your old holds stayed locked (cross-check finding
 * 49). A changed connection or commands file takes effect on a full reload.
 */
const rooms: Map<string, Promise<Project>> = (import.meta.hot?.data.rooms as Map<string, Promise<Project>> | undefined) ?? new Map();
if (import.meta.hot) import.meta.hot.data.rooms = rooms;

export function openRoom(roomId: string, identity: Identity): Promise<Project> {
  let opening = rooms.get(roomId);
  if (!opening) {
    opening = connectRoom(roomId, identity);
    rooms.set(roomId, opening);
    opening.catch(() => rooms.delete(roomId));
  }
  return opening;
}

/** The epoch this browser last opened a room at: offline, its local copy is found by it. */
const EPOCH_KEY = (roomId: string) => `dawble:epoch:${roomId}`;
function lastEpoch(roomId: string): number | null {
  try {
    const v = Number(localStorage.getItem(EPOCH_KEY(roomId)));
    return Number.isInteger(v) && v > 0 ? v : null;
  } catch {
    return null;
  }
}
function rememberEpoch(roomId: string, epoch: number) {
  try {
    localStorage.setItem(EPOCH_KEY(roomId), String(epoch));
  } catch {
    // Storage unavailable: offline opening needs it.
  }
}

async function connectRoom(roomId: string, identity: Identity): Promise<Project> {
  const secret = takeSecretFromUrl(roomId);
  if (!secret) throw new SessionError("forbidden", "This browser has no key for this project. Open the full invite link.");
  // Offline (cross-check finding 8): a project opened here before opens from this device's copy,
  // and the connection is made when the server can be reached.
  let session: Awaited<ReturnType<typeof startSession>> | null = null;
  try {
    session = await startSession(roomId, secret);
    rememberEpoch(roomId, session.epoch);
  } catch (e) {
    if (!(e instanceof SessionError) || e.kind !== "network" || lastEpoch(roomId) === null) throw e;
  }
  const epoch = session?.epoch ?? lastEpoch(roomId)!;
  const dbName = `dawble:${roomId}:${epoch}`;
  // Without this device's storage, a shared project still opens from the server (not kept here).
  let doc: Y.Doc;
  try {
    ({ doc } = await openLocalCopy(dbName));
  } catch (e) {
    if (!(e instanceof StorageUnavailable)) throw e;
    doc = new Y.Doc();
    localSavingOff = true;
  }
  const connection = new ConnectionStore();
  if (!session) connection.set("offline");
  // Opened offline: the first token comes once the server answers. A different epoch then means
  // the project was reset on the server: this copy is set aside and the page reloads from it.
  /** The newest secret this browser has (a new link made here replaces it). */
  const currentSecret = () => secretOf(roomId) ?? secret;
  let source = session ? tokenSource(roomId, currentSecret, session) : null;
  const ensure = async () => {
    if (source) return source;
    const s = await startSession(roomId, currentSecret());
    if (s.epoch !== epoch) {
      rememberEpoch(roomId, s.epoch);
      location.reload();
      throw new SessionError("network", "Reloading for the server's copy.");
    }
    source = tokenSource(roomId, currentSecret, s);
    return source;
  };
  const token = Object.assign(async () => (await ensure())(), { fresh: async () => (await ensure()).fresh() });
  const provider = new YProvider(location.host, roomId, doc, {
    party: "dawble-room",
    // Never throws: the library gives up for good if the first one fails (opened offline). Without
    // a token the server refuses the connection, and the library's retry asks again.
    params: async () => {
      try {
        return { t: await token() };
      } catch {
        return {};
      }
    },
    // The server is the source of truth; tabs don't sync with each other directly.
    disableBc: true,
  });
  provider.on("status", ({ status }: { status: string }) => connection.fromProvider(status, provider.synced));
  provider.on("synced", (synced: boolean) => connection.fromProvider(provider.wsconnected ? "connected" : "connecting", synced));
  keepAlive(provider);
  // The invite link was replaced (finding 36). Making it here: wait for the new secret. Otherwise
  // ask for a new token: with the old link's secret the server says the link no longer works.
  let rotating = false;
  provider.on("connection-close", (event: CloseEvent | null) => {
    if (event?.code !== CLOSE_LINK_CHANGED || rotating) return;
    token.fresh().catch((e: unknown) => {
      if (e instanceof SessionError && e.kind === "forbidden") {
        provider.disconnect();
        connection.set("linkChanged");
      }
    });
  });
  const rotateLink = async () => {
    rotating = true;
    try {
      await rotateSecret(roomId, await token());
      await token.fresh();
    } finally {
      rotating = false;
    }
    if (!provider.wsconnected) provider.connect();
    return inviteLink(roomId)!;
  };
  provider.on("connection-close", (event: CloseEvent | null) => {
    // Only a message the server couldn't read means this copy may hold bad data. A message that
    // was too large (4413) or too many messages (4429) is not the data's fault: keep the copy and
    // reconnect; the catch-up message on reconnect carries the edit (it may be far larger).
    if (event?.code !== CLOSE_INVALID) return;
    // The server rejected something this browser sent. Its local copy may hold the bad data,
    // and would resend it on every reconnect, so wipe it and reload from the server.
    provider.disconnect();
    void clearDocument(dbName).then(() => location.reload());
  });
  return {
    doc,
    store: new ProjectStore(doc),
    commands: createCommands(doc, { author: () => identity.id, onLimit }),
    undo: createUndoManager(doc),
    room: { roomId, provider, connection, token, rotateLink, presence: new PresenceClient(provider.awareness, identity) },
  };
}

/** Name of the window event sent when an edit is refused at a project limit (the studio shows it). */
export const LIMIT_EVENT = "dawble:limit";
const onLimit = (message: string) => window.dispatchEvent(new CustomEvent(LIMIT_EVENT, { detail: message }));

/**
 * A connection can die without closing (a router drop): the socket stays "open" for minutes and
 * the bar said Synced (cross-check finding 45). Every 10 s this sends "ping" (the server answers
 * "pong" without waking the room); after 30 s with no message at all it reconnects, which the bar
 * shows, and so does a connection that stays unsynced for 30 s (its sync messages were lost). It
 * also reconnects as soon as the computer is back online.
 */
const SILENT_MS = (import.meta.env.DEV && Number(globalThis.localStorage?.getItem("dawble:silent-ms"))) || 30_000;
function keepAlive(provider: YProvider) {
  let heard = Date.now();
  /** When the current connection opened without being synced yet (null once synced). */
  let unsyncedSince: number | null = null;
  let socket: WebSocket | null = null;
  const hear = () => {
    heard = Date.now();
  };
  const watch = () => {
    const ws = provider.ws as WebSocket | null;
    if (ws === socket) return;
    socket?.removeEventListener("message", hear);
    socket = ws;
    socket?.addEventListener("message", hear);
    heard = Date.now();
  };
  const reconnect = () => {
    unsyncedSince = null;
    provider.disconnect();
    provider.connect();
  };
  provider.on("status", watch);
  setInterval(() => {
    watch();
    if (!provider.wsconnected) return;
    if (Date.now() - heard > SILENT_MS) return reconnect();
    // Connected but never synced (the sync messages were lost while the line was dead): ask again.
    if (provider.synced) unsyncedSince = null;
    else if (unsyncedSince === null) unsyncedSince = Date.now();
    else if (Date.now() - unsyncedSince > SILENT_MS) return reconnect();
    try {
      provider.ws?.send("ping");
    } catch {
      /* closing: the provider reconnects */
    }
  }, SILENT_MS / 3);
  window.addEventListener("online", () => {
    if (Date.now() - heard > SILENT_MS / 3) reconnect();
  });
}

/** Connection status for the status bar. */
export class ConnectionStore {
  private state: ConnectionState = "connecting";
  private readonly listeners = new Set<() => void>();

  constructor() {
    window.addEventListener("online", () => this.emit());
    window.addEventListener("offline", () => this.set("offline"));
  }

  fromProvider(status: string, synced: boolean) {
    if (status === "connected") this.set(synced ? "synced" : "connecting");
    else this.set(navigator.onLine ? "reconnecting" : "offline");
  }

  set(state: ConnectionState) {
    if (state === this.state) return;
    this.state = state;
    this.emit();
  }

  private emit() {
    this.listeners.forEach((l) => l());
  }

  readonly subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => {
      this.listeners.delete(l);
    };
  };

  readonly get = () => this.state;
}
