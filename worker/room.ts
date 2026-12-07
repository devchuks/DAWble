/**
 * One Durable Object per project (docs/05-server.md#dawbleroom-the-durable-object).
 *
 * Differences from stock y-partyserver, all deliberate:
 * - Hibernation is on, so idle rooms aren't billed.
 * - onStart is reimplemented without the library's lodash.debounce save timer (issue #427):
 *   a pending timer stops the object hibernating. Saves use a Durable Object alarm 5 s after
 *   the first unsaved change (under the 10 s idle limit), and immediately when the room empties.
 * - Every incoming message is size- and rate-limited; presence is sanitised before relay.
 * - Bad data is repaired after it's applied (shared/repair.ts), never rejected.
 */
import * as Y from "yjs";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import * as syncProtocol from "y-protocols/sync";
import * as awarenessProtocol from "y-protocols/awareness";
import { YServer } from "y-partyserver";
import type { Connection, ConnectionContext } from "partyserver";
import { SERVER, SYSTEM, getPatterns, getSamples, purgeBin, seedProject } from "../shared/doc";
import { repairDoc } from "../shared/repair";
import { restoreInto } from "../shared/restore";
import { firstAwarenessClient, sanitizeAwarenessUpdate } from "../shared/presence";
import { nanoid } from "nanoid";
import { randomSecret, sameString, sha256, type Role } from "./auth";
import { ROOM_SAMPLE_BYTES, SAMPLE_MAX_BYTES, audioKind, sampleId } from "../shared/audioFile";

export interface Env {
  DawbleRoom: DurableObjectNamespace<DawbleRoom>;
  AddressLimits?: DurableObjectNamespace<import("./limits").AddressLimits>;
  TOKEN_SECRET: string;
  ALLOWED_ORIGINS: string;
}

/** Snapshot and backup parts: 1 MB each (a SQLite value is limited to 2 MB). */
const PART_BYTES = 1024 * 1024;
export const splitParts = (data: Uint8Array): Uint8Array[] => {
  const out: Uint8Array[] = [];
  for (let at = 0; at < data.byteLength; at += PART_BYTES) out.push(data.subarray(at, at + PART_BYTES));
  return out.length ? out : [data];
};
export const joinParts = (parts: readonly Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
};

const MESSAGE_SYNC = 0;
const MESSAGE_AWARENESS = 1;
const LOAD = Symbol("load");

const SAVE_DELAY_MS = 5_000;
const BACKUP_EVERY_MS = 60 * 60 * 1000;
/** The last 20 hourly backups, plus the last backup of each of the last 14 days. */
const BACKUPS_KEPT = 20;
const DAILY_BACKUPS_KEPT = 14;
const DAY_MS = 24 * 60 * 60 * 1000;
const PURGE_EVERY_MS = 24 * 60 * 60 * 1000;
/** Uploaded sample files nothing uses are freed this long after upload at the earliest. */
const SAMPLE_GRACE_MS = 24 * 60 * 60 * 1000;
/** The bucket key for the whole room's message allowance. */
const ROOM_BUCKET = "room";
export const LIMITS = {
  /**
   * A single edit message. Duplicating or splitting a pattern of thousands of notes is one edit
   * (a 4,000-note pattern is about 350 KB); Cloudflare accepts up to 32 MiB a message.
   */
  updateBytes: 1024 * 1024,
  /** A browser's first sync after being offline can carry a lot of edits. */
  syncStep2Bytes: 8 * 1024 * 1024,
  /**
   * One person's presence. Holding 256 notes, selecting 256 and dragging 128 is about 22 KB; the
   * browser also trims its presence to PRESENCE_BUDGET (shared/presence.ts) before sending.
   */
  awarenessBytes: 32 * 1024,
  /**
   * Above this a save is logged as large (it is still saved, in parts). A busy project is a few
   * hundred KB; the model's limits allow far more (cross-check finding 2).
   */
  documentBytes: 16 * 1024 * 1024,
  /** Token bucket: burst of 400 messages, refilled at 60 a second (drags send ~20/s). */
  burst: 400,
  perSecond: 60,
  /** The whole room's bucket, shared by every connection: room for about six busy producers. */
  roomBurst: 2400,
  roomPerSecond: 360,
} as const;

/**
 * Close codes the client understands (src/collab/connect.ts). Only `invalid` (a message the server
 * can't read) makes the browser drop its local copy; `tooLarge` and `tooMany` keep it and reconnect.
 */
export const CLOSE = {
  invalid: 4400,
  tooLarge: 4413,
  tooMany: 4429,
  /** A text message (only "ping" is expected, and the runtime answers it). */
  unsupported: 1003,
  /** The invite link was changed: a token of the old link (the browser asks for a new one). */
  linkChanged: 4401,
} as const;
const CLOSE_LINK_CHANGED = CLOSE.linkChanged;

interface ConnState {
  role?: Role;
  /** The presence client id this connection announced first; it may speak only for that one. */
  presenceId?: number;
}

export class DawbleRoom extends YServer<Env> {
  static override options = { hibernate: true };

  private dirty = false;
  private readonly buckets = new Map<string, { tokens: number; at: number }>();

  // ---------- Lifecycle ----------

  override async onStart() {
    // Keep-alive: browsers send "ping" every 10 s; the runtime answers "pong" without waking the
    // room, so it still sleeps between edits. A browser that hears nothing for 30 s knows its
    // connection is dead and reconnects (cross-check finding 45).
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    this.sql`CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v BLOB)`;
    this.sql`CREATE TABLE IF NOT EXISTS backups (ts INTEGER PRIMARY KEY, data BLOB)`;
    // The snapshot and backups in 1 MB parts, as samples: a SQLite value is limited to 2 MB, and a
    // snapshot in one value stopped the room saving once the project passed that (until 28 Nov 2026).
    this.sql`CREATE TABLE IF NOT EXISTS snapshot_parts (part INTEGER PRIMARY KEY, data BLOB)`;
    this.sql`CREATE TABLE IF NOT EXISTS backup_parts (ts INTEGER, part INTEGER, data BLOB, PRIMARY KEY (ts, part))`;
    // Samples: one row per file, its bytes in 1 MB parts (a SQLite value is limited to 2 MB).
    this.sql`CREATE TABLE IF NOT EXISTS samples (id TEXT PRIMARY KEY, size INTEGER, created INTEGER)`;
    this.sql`CREATE TABLE IF NOT EXISTS sample_parts (id TEXT, part INTEGER, data BLOB, PRIMARY KEY (id, part))`;
    const parts = this.sql<{ data: ArrayBuffer }>`SELECT data FROM snapshot_parts ORDER BY part`;
    if (parts.length) Y.applyUpdate(this.document, joinParts(parts.map((p) => new Uint8Array(p.data))), LOAD);
    else {
      // Rooms saved before 28 Nov 2026 have their snapshot in one value.
      const row = this.sql<{ v: ArrayBuffer }>`SELECT v FROM kv WHERE k = 'snapshot'`[0];
      if (row) Y.applyUpdate(this.document, new Uint8Array(row.v), LOAD);
    }

    // Relay every document update to all connections (the same as stock y-partyserver).
    this.document.on("update", (update: Uint8Array, origin: unknown) => {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MESSAGE_SYNC);
      syncProtocol.writeUpdate(encoder, update);
      const message = encoding.toUint8Array(encoder);
      for (const conn of this.getConnections()) safeSend(conn, message);
      if (origin !== LOAD) this.markDirty();
    });

    // Repair after anything a browser applied; also stamp bin times with the server clock.
    this.document.on("afterTransaction", (tr: Y.Transaction) => {
      if (tr.origin === SERVER || tr.origin === LOAD || tr.origin === SYSTEM) return;
      const binned = binnedPatterns(tr);
      queueMicrotask(() => {
        const fixes = repairDoc(this.document, Date.now());
        if (fixes.length) console.warn(`room ${this.name}: repaired`, fixes.slice(0, 10));
        if (binned.length) this.stampBinTimes(binned);
      });
    });

    // Track which presence states each connection owns (stock behaviour, survives hibernation).
    this.document.awareness.on(
      "update",
      (
        { added, updated, removed }: { added: number[]; updated: number[]; removed: number[] },
        conn: Connection | null,
      ) => {
        if (conn === null) {
          // A server-side change: a connection closed and its presence was removed. Tell everyone,
          // or a partner who dropped without saying goodbye stays on screen until the 45 s
          // timeout. (The library does this; leaving it out of this override was a bug, found 26 Nov.)
          const changed = [...added, ...updated, ...removed];
          if (!changed.length) return;
          const encoder = encoding.createEncoder();
          encoding.writeVarUint(encoder, MESSAGE_AWARENESS);
          encoding.writeVarUint8Array(encoder, awarenessProtocol.encodeAwarenessUpdate(this.document.awareness, changed));
          const out = encoding.toUint8Array(encoder);
          for (const c of this.getConnections()) safeSend(c, out);
          return;
        }
        const ids = new Set(getAwarenessIds(conn));
        added.forEach((id) => ids.add(id));
        removed.forEach((id) => ids.delete(id));
        setAwarenessIds(conn, [...ids]);
      },
    );

    // After waking from hibernation, ask connected browsers for anything the server lacks.
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_SYNC);
    syncProtocol.writeSyncStep1(encoder, this.document);
    const message = encoding.toUint8Array(encoder);
    for (const conn of this.getConnections()) safeSend(conn, message);
  }

  override onConnect(conn: Connection, ctx: ConnectionContext) {
    // A token from before the invite link was changed: refused (finding 36). The browser that made
    // the new link gets a new token; anyone else is told the link no longer works.
    if (this.staleLink(ctx.request)) {
      conn.close(CLOSE_LINK_CHANGED, "link changed");
      return;
    }
    const role = ctx.request.headers.get("x-dawble-role") === "edit" ? "edit" : undefined;
    conn.setState((prev: ConnState | null) => ({ ...(prev ?? {}), role }));
    super.onConnect(conn, ctx);
  }

  override isReadOnly(conn: Connection) {
    return (conn.state as ConnState | null)?.role !== "edit";
  }

  override async onClose(conn: Connection, code: number, reason: string, wasClean: boolean) {
    super.onClose(conn, code, reason, wasClean);
    this.buckets.delete(conn.id);
    if (![...this.getConnections()].some((c) => c.id !== conn.id)) await this.save();
  }

  // ---------- Messages: limits, then the stock sync handling ----------

  override handleMessage(conn: Connection, message: string | ArrayBuffer | ArrayBufferView) {
    // Text: DAWble sends only "ping", which the runtime answers before it gets here. Anything else
    // skipped every limit before (finding 33), so the connection is closed (the browser reconnects).
    if (typeof message === "string") {
      conn.close(CLOSE.unsupported, "Text messages aren't used");
      return;
    }
    const bytes =
      message instanceof ArrayBuffer
        ? new Uint8Array(message)
        : new Uint8Array(message.buffer, message.byteOffset, message.byteLength);
    // Per connection, and for the whole room: reconnecting doesn't reset the room's allowance.
    if (!this.takeToken(conn.id) || !this.takeToken(ROOM_BUCKET, LIMITS.roomBurst, LIMITS.roomPerSecond)) {
      conn.close(CLOSE.tooMany, "Too many messages");
      return;
    }
    const decoder = decoding.createDecoder(bytes);
    let kind: number;
    let sub = -1;
    try {
      kind = decoding.readVarUint(decoder);
      if (kind === MESSAGE_SYNC) sub = decoding.readVarUint(decoder);
    } catch {
      conn.close(CLOSE.invalid, "Unreadable message");
      return;
    }
    const limit =
      kind === MESSAGE_AWARENESS
        ? LIMITS.awarenessBytes
        : sub === syncProtocol.messageYjsSyncStep2
          ? LIMITS.syncStep2Bytes
          : LIMITS.updateBytes;
    if (bytes.byteLength > limit) {
      conn.close(CLOSE.tooLarge, "Message too large");
      return;
    }
    if (kind === MESSAGE_AWARENESS) {
      this.relayPresence(conn, decoding.readVarUint8Array(decoding.createDecoder(bytes.subarray(1))));
      return;
    }
    super.handleMessage(conn, bytes);
  }

  /** Sanitises presence, applies it, and relays the sanitised version to everyone. */
  private relayPresence(conn: Connection, update: Uint8Array) {
    // Bound to the first client id this connection announced (finding 34): it can't overwrite,
    // remove or fake anyone else's presence (their holds and play-together state).
    // Kept on the connection, so it survives the room sleeping (hibernation).
    let id = (conn.state as ConnState | null)?.presenceId;
    if (id === undefined) {
      const first = firstAwarenessClient(update);
      if (first === null) return;
      id = first;
      const presenceId = first;
      conn.setState((prev: ConnState | null) => ({ ...(prev ?? {}), presenceId }));
    }
    const clean = sanitizeAwarenessUpdate(update, id);
    if (!clean) return;
    awarenessProtocol.applyAwarenessUpdate(this.document.awareness, clean, conn);
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_AWARENESS);
    encoding.writeVarUint8Array(encoder, clean);
    const out = encoding.toUint8Array(encoder);
    for (const c of this.getConnections()) safeSend(c, out);
  }

  private takeToken(id: string, burst: number = LIMITS.burst, perSecond: number = LIMITS.perSecond): boolean {
    const now = Date.now();
    const b = this.buckets.get(id) ?? { tokens: burst, at: now };
    b.tokens = Math.min(burst, b.tokens + ((now - b.at) / 1000) * perSecond);
    b.at = now;
    this.buckets.set(id, b);
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  }

  // ---------- Saving ----------

  private markDirty() {
    this.dirty = true;
    void this.ctx.storage.getAlarm().then((at) => {
      if (at === null) return this.ctx.storage.setAlarm(Date.now() + SAVE_DELAY_MS);
    });
  }

  override async onAlarm() {
    await this.save();
    this.housekeeping();
  }

  async save() {
    if (!this.dirty) return;
    const data = Y.encodeStateAsUpdate(this.document);
    if (data.byteLength > LIMITS.documentBytes) console.warn(`room ${this.name}: a large save, ${data.byteLength} bytes`);
    const parts = splitParts(data);
    const storage = this.ctx.storage;
    // All parts replace the old ones together, or not at all. BLOBs go through the storage API
    // directly; partyserver's sql`` helper takes text and numbers.
    storage.transactionSync(() => {
      storage.sql.exec("DELETE FROM snapshot_parts");
      parts.forEach((p, i) => storage.sql.exec("INSERT INTO snapshot_parts (part, data) VALUES (?, ?)", i, p.slice().buffer));
      storage.sql.exec("DELETE FROM kv WHERE k = 'snapshot'");
    });
    this.dirty = false;
    const last = this.sql<{ ts: number | null }>`SELECT MAX(ts) AS ts FROM backup_parts`[0]?.ts ?? 0;
    const now = Date.now();
    if (now - last >= BACKUP_EVERY_MS) this.writeBackup(parts, now);
  }

  /** Stores a backup at `ts`, then drops all but the kept hourly and daily ones. */
  private writeBackup(parts: readonly Uint8Array[], ts: number) {
    const storage = this.ctx.storage;
    storage.transactionSync(() => {
      storage.sql.exec("DELETE FROM backup_parts WHERE ts = ?", ts);
      parts.forEach((p, i) => storage.sql.exec("INSERT INTO backup_parts (ts, part, data) VALUES (?, ?, ?)", ts, i, p.slice().buffer));
      storage.sql.exec(
        `DELETE FROM backup_parts WHERE ts NOT IN (SELECT DISTINCT ts FROM backup_parts ORDER BY ts DESC LIMIT ?)
           AND ts NOT IN (SELECT MAX(ts) FROM backup_parts GROUP BY ts / ? ORDER BY 1 DESC LIMIT ?)`,
        BACKUPS_KEPT,
        DAY_MS,
        DAILY_BACKUPS_KEPT,
      );
    });
  }

  /** The stored backups, newest first: when each was taken and its size. */
  private listBackups(): Response {
    const rows = this.sql<{ ts: number; bytes: number }>`SELECT ts, SUM(LENGTH(data)) AS bytes FROM backup_parts GROUP BY ts ORDER BY ts DESC`;
    return Response.json({ backups: rows.map((r) => ({ at: r.ts, bytes: r.bytes })) });
  }

  /**
   * Restores the backup taken at `at`: first the current state is backed up (so the restore can
   * itself be undone by restoring that), then the backup is written in as one edit (shared/restore.ts).
   */
  private async restoreBackup(request: Request): Promise<Response> {
    const { at } = (await request.json().catch(() => ({}))) as { at?: unknown };
    if (typeof at !== "number" || !Number.isInteger(at)) return Response.json({ error: "no such backup" }, { status: 400 });
    const rows = this.sql<{ data: ArrayBuffer }>`SELECT data FROM backup_parts WHERE ts = ${at} ORDER BY part`;
    if (!rows.length) return Response.json({ error: "no such backup" }, { status: 404 });
    const now = Date.now();
    this.writeBackup(splitParts(Y.encodeStateAsUpdate(this.document)), now);
    try {
      restoreInto(this.document, joinParts(rows.map((r) => new Uint8Array(r.data))), SERVER);
    } catch {
      return Response.json({ error: "backup unreadable" }, { status: 422 });
    }
    repairDoc(this.document, now);
    this.dirty = true;
    await this.save();
    return Response.json({ restored: at, before: now });
  }

  /** Daily: empty the bin of patterns deleted more than 30 days ago. */
  private housekeeping() {
    const now = Date.now();
    const last = Number(this.sql<{ v: string }>`SELECT v FROM kv WHERE k = 'lastPurge'`[0]?.v ?? 0);
    if (now - last < PURGE_EVERY_MS) return;
    const purged = purgeBin(this.document, now, SERVER);
    this.sql`INSERT OR REPLACE INTO kv (k, v) VALUES ('lastPurge', ${String(now)})`;
    if (purged.length) console.log(`room ${this.name}: emptied ${purged.length} pattern(s) from the bin`);
    const freed = this.freeUnusedSamples(now);
    if (freed) console.log(`room ${this.name}: freed ${freed} unused sample(s)`);
  }

  /**
   * Deletes stored sample files that neither the project nor any kept backup uses, a day after
   * upload at the earliest (an upload's sample entry can arrive just after its bytes). Removed
   * samples used to count against the 100 MB for ever (finding 33). Returns how many went.
   */
  freeUnusedSamples(now = Date.now()): number {
    const used = new Set<string>(getSamples(this.document).keys());
    const backups = this.sql<{ ts: number }>`SELECT DISTINCT ts FROM backup_parts`;
    for (const { ts } of backups) {
      const rows = this.sql<{ data: ArrayBuffer }>`SELECT data FROM backup_parts WHERE ts = ${ts} ORDER BY part`;
      const doc = new Y.Doc();
      try {
        Y.applyUpdate(doc, joinParts(rows.map((r) => new Uint8Array(r.data))));
        for (const id of getSamples(doc).keys()) used.add(id);
      } catch {
        // An unreadable backup: keep every sample (it might need any of them).
        doc.destroy();
        return 0;
      }
      doc.destroy();
    }
    const stale = this.sql<{ id: string }>`SELECT id FROM samples WHERE created < ${now - SAMPLE_GRACE_MS}`.filter((r) => !used.has(r.id));
    for (const { id } of stale) {
      this.sql`DELETE FROM sample_parts WHERE id = ${id}`;
      this.sql`DELETE FROM samples WHERE id = ${id}`;
    }
    return stale.length;
  }

  private stampBinTimes(ids: string[]) {
    this.document.transact(() => {
      for (const id of ids) {
        const p = getPatterns(this.document).get(id);
        if (p instanceof Y.Map && typeof p.get("deleted") === "number") p.set("deleted", Date.now());
      }
    }, SERVER);
  }

  // ---------- HTTP: create a room, start a session ----------

  override async onRequest(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "POST" && url.pathname.endsWith("/create")) return this.create(request);
    // Every other request comes with a session token, checked by the Worker; its link must be current.
    if (!url.pathname.endsWith("/session") && this.staleLink(request))
      return Response.json({ error: "link no longer works" }, { status: 401 });
    if (request.method === "POST" && url.pathname.endsWith("/rotate")) return this.rotate();
    if (request.method === "POST" && url.pathname.endsWith("/session")) return this.session(request);
    if (request.method === "PUT" && url.pathname.endsWith("/sample")) return this.putSample(request);
    if (request.method === "GET" && url.pathname.endsWith("/backups")) return this.listBackups();
    if (request.method === "POST" && url.pathname.endsWith("/restore")) return this.restoreBackup(request);
    const get = url.pathname.match(/\/sample\/([0-9a-f]{64})$/);
    if (request.method === "GET" && get) return this.getSample(get[1]!);
    return new Response("Not found", { status: 404 });
  }

  private secretHash(): string | null {
    return this.sql<{ v: string }>`SELECT v FROM kv WHERE k = 'secretHash'`[0]?.v ?? null;
  }

  /** The invite link's generation: 1 at creation, one more for each new link. */
  private linkGen(): number {
    return Number(this.sql<{ v: string }>`SELECT v FROM kv WHERE k = 'linkGen'`[0]?.v ?? 1);
  }

  /** Whether a request's token was made for an older invite link. */
  private staleLink(request: Request): boolean {
    const gen = Number(request.headers.get("x-dawble-gen") ?? 1);
    return !(gen >= this.linkGen());
  }

  /**
   * A new invite link (finding 36): a new secret, the generation raised so older tokens are
   * refused, and every connection closed. Returns the new secret.
   */
  private async rotate(): Promise<Response> {
    if (this.secretHash() === null) return Response.json({ error: "no such project" }, { status: 404 });
    const secret = randomSecret();
    const gen = this.linkGen() + 1;
    this.sql`INSERT OR REPLACE INTO kv (k, v) VALUES ('secretHash', ${await sha256(secret)})`;
    this.sql`INSERT OR REPLACE INTO kv (k, v) VALUES ('linkGen', ${String(gen)})`;
    for (const conn of this.getConnections()) conn.close(CLOSE_LINK_CHANGED, "link changed");
    return Response.json({ secret, gen });
  }

  private epoch(): number {
    return Number(this.sql<{ v: string }>`SELECT v FROM kv WHERE k = 'epoch'`[0]?.v ?? 1);
  }

  /**
   * Creates the project. The body may carry a Yjs update with existing content (a project
   * saved on this device); it's repaired like any other input. Otherwise the server seeds the
   * default first pattern; browsers never seed.
   */
  // ---------- Samples (docs/05-server.md#samples) ----------

  /**
   * Stores an audio file under its SHA-256 (so the same file is stored once) and returns the id.
   * The Worker has already checked the session token. Refuses anything that isn't audio, files
   * over 10 MB, and going over the project's 100 MB.
   */
  private async putSample(request: Request): Promise<Response> {
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.byteLength > SAMPLE_MAX_BYTES) return Response.json({ error: "file over 10 MB" }, { status: 413 });
    if (!audioKind(bytes)) return Response.json({ error: "not an audio file DAWble can read" }, { status: 415 });
    const id = await sampleId(bytes);
    if (this.sql`SELECT id FROM samples WHERE id = ${id}`.length) return Response.json({ id, size: bytes.byteLength });
    const used = this.sql<{ total: number | null }>`SELECT SUM(size) AS total FROM samples`[0]?.total ?? 0;
    if (used + bytes.byteLength > ROOM_SAMPLE_BYTES)
      return Response.json({ error: "this project's 100 MB of samples is full" }, { status: 507 });
    const PART = 1024 * 1024;
    for (let i = 0; i * PART < bytes.byteLength; i++)
      // Binary values go through storage.sql.exec, as the snapshot does (this.sql's types take no blobs).
      this.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO sample_parts (id, part, data) VALUES (?, ?, ?)",
        id,
        i,
        bytes.slice(i * PART, (i + 1) * PART).buffer,
      );
    this.sql`INSERT INTO samples (id, size, created) VALUES (${id}, ${bytes.byteLength}, ${Date.now()})`;
    return Response.json({ id, size: bytes.byteLength });
  }

  private getSample(id: string): Response {
    const parts = this.sql<{ data: ArrayBuffer }>`SELECT data FROM sample_parts WHERE id = ${id} ORDER BY part`;
    if (!parts.length) return new Response("No such sample", { status: 404 });
    const out = new Uint8Array(parts.reduce((n, p) => n + p.data.byteLength, 0));
    let at = 0;
    for (const p of parts) {
      out.set(new Uint8Array(p.data), at);
      at += p.data.byteLength;
    }
    return new Response(out, {
      // Immutable: an id is the hash of the bytes.
      headers: { "Content-Type": "application/octet-stream", "Cache-Control": "private, max-age=31536000, immutable" },
    });
  }

  private async create(request: Request): Promise<Response> {
    if (this.secretHash() !== null) return Response.json({ error: "exists" }, { status: 409 });
    const body = new Uint8Array(await request.arrayBuffer());
    if (body.byteLength > LIMITS.syncStep2Bytes) return Response.json({ error: "too large" }, { status: 413 });
    const now = Date.now();
    if (body.byteLength) {
      try {
        Y.applyUpdate(this.document, body, SYSTEM);
      } catch {
        return Response.json({ error: "unreadable project" }, { status: 400 });
      }
      repairDoc(this.document, now);
    }
    if (getPatterns(this.document).size === 0) seedProject(this.document, nanoid(), now);
    const secret = randomSecret();
    this.sql`INSERT OR REPLACE INTO kv (k, v) VALUES ('secretHash', ${await sha256(secret)})`;
    this.sql`INSERT OR REPLACE INTO kv (k, v) VALUES ('epoch', '1')`;
    this.dirty = true;
    await this.save();
    return Response.json({ secret, epoch: 1 });
  }

  private async session(request: Request): Promise<Response> {
    const stored = this.secretHash();
    if (stored === null) return Response.json({ error: "no such project" }, { status: 404 });
    const { secret } = (await request.json().catch(() => ({}))) as { secret?: unknown };
    if (typeof secret !== "string" || secret.length > 64 || !sameString(await sha256(secret), stored))
      return Response.json({ error: "link no longer works" }, { status: 403 });
    return Response.json({ role: "edit" satisfies Role, epoch: this.epoch(), gen: this.linkGen() });
  }
}

/** Pattern ids whose `deleted` field was set by this transaction. */
function binnedPatterns(tr: Y.Transaction): string[] {
  const ids: string[] = [];
  tr.changed.forEach((keys, type) => {
    if (!keys.has("deleted") || !(type instanceof Y.Map)) return;
    const parent = type._item?.parentSub;
    if (typeof parent === "string" && typeof type.get("deleted") === "number") ids.push(parent);
  });
  return ids;
}

const AWARENESS_IDS_KEY = "__ypsAwarenessIds";
function getAwarenessIds(conn: Connection): number[] {
  return (conn.state as Record<string, number[]> | null)?.[AWARENESS_IDS_KEY] ?? [];
}
function setAwarenessIds(conn: Connection, ids: number[]) {
  conn.setState((prev: Record<string, unknown> | null) => ({ ...(prev ?? {}), [AWARENESS_IDS_KEY]: ids }));
}

function safeSend(conn: Connection, message: Uint8Array) {
  try {
    conn.send(message);
  } catch {
    /* the socket is closing */
  }
}
