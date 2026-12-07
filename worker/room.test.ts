/**
 * Server tests in the Workers runtime: access checks, saving, sleeping (hibernation) and waking,
 * repair, and limits. See docs/07-testing.md (layer 2).
 */
import { SELF, abortAllDurableObjects, env, evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import * as awarenessProtocol from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import { createCommands } from "../shared/commands";
import { getMeta, getNotes, getPattern, getSamples, insertPattern, readProject, seedProject } from "../shared/doc";
import type { DawbleRoom } from "./room";

const ORIGIN = "https://dawble.test";

async function createRoom() {
  const res = await SELF.fetch(`${ORIGIN}/api/rooms`, { method: "POST", headers: { Origin: ORIGIN } });
  expect(res.status).toBe(200);
  return (await res.json()) as { roomId: string; secret: string };
}

async function token(roomId: string, secret: string) {
  const res = await SELF.fetch(`${ORIGIN}/api/rooms/${roomId}/session`, {
    method: "POST",
    headers: { Origin: ORIGIN, "Content-Type": "application/json" },
    body: JSON.stringify({ secret }),
  });
  expect(res.status).toBe(200);
  return ((await res.json()) as { token: string }).token;
}

const stubFor = (roomId: string) => env.DawbleRoom.get(env.DawbleRoom.idFromName(roomId));

/**
 * The room's current document, read from inside the object. runInDurableObject reaches the
 * instance directly, skipping partyserver's start-up, so start it first: after a sleep or a
 * restart that loads the saved project, exactly as the next real message or request would.
 */
const inRoom = <T,>(roomId: string, fn: (room: DawbleRoom) => T) =>
  runInDurableObject(stubFor(roomId), async (room: DawbleRoom) => {
    await room.__unsafe_ensureInitialized();
    return fn(room);
  });
const serverProject = (roomId: string) => inRoom(roomId, (room) => readProject(room.document));
const serverState = (roomId: string) => inRoom(roomId, (room) => Y.encodeStateAsUpdate(room.document));

async function connect(roomId: string, t: string, origin = ORIGIN) {
  const res = await SELF.fetch(`${ORIGIN}/parties/dawble-room/${roomId}?t=${encodeURIComponent(t)}`, {
    headers: { Upgrade: "websocket", Origin: origin },
  });
  return res;
}

function updateMessage(update: Uint8Array) {
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, 0);
  syncProtocol.writeUpdate(enc, update);
  return encoding.toUint8Array(enc);
}

/** A client doc that starts from the server's state and records its own edits. */
async function clientFor(roomId: string) {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, await serverState(roomId));
  const sent: Uint8Array[] = [];
  doc.on("update", (u: Uint8Array) => sent.push(u));
  return { doc, commands: createCommands(doc), take: () => sent.splice(0) };
}

/** Creates a room and opens an accepted sync socket to it. */
async function newRoomWithSocket() {
  const { roomId, secret } = await createRoom();
  const res = await connect(roomId, await token(roomId, secret));
  const ws = res.webSocket!;
  ws.accept();
  return { roomId, secret, ws };
}

const settle = () => new Promise((r) => setTimeout(r, 50));

describe("access", () => {
  it("creating a room needs a same-origin request", async () => {
    const res = await SELF.fetch(`${ORIGIN}/api/rooms`, { method: "POST", headers: { Origin: "https://evil.test" } });
    expect(res.status).toBe(403);
  });

  it("the invite secret is required for a session", async () => {
    const { roomId } = await createRoom();
    const res = await SELF.fetch(`${ORIGIN}/api/rooms/${roomId}/session`, {
      method: "POST",
      headers: { Origin: ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify({ secret: "wrong" }),
    });
    expect(res.status).toBe(403);
  });

  it("sync connections need a valid token from the right origin", async () => {
    const { roomId, secret } = await createRoom();
    expect((await connect(roomId, "forged.token")).status).toBe(401);
    expect((await connect(roomId, await token(roomId, secret), "https://evil.test")).status).toBe(403);
    const ok = await connect(roomId, await token(roomId, secret));
    expect(ok.status).toBe(101);
    ok.webSocket!.accept();
    ok.webSocket!.close();
  });

  it("a token for one room doesn't open another", async () => {
    const a = await createRoom();
    const b = await createRoom();
    expect((await connect(b.roomId, await token(a.roomId, a.secret))).status).toBe(401);
  });
});

describe("saving and sleeping", () => {
  it("the server seeds one pattern when a room is created", async () => {
    const { roomId } = await createRoom();
    const project = await serverProject(roomId);
    expect(project.patterns.map((p) => p.name)).toEqual(["Pattern 1"]);
  });

  it("an edit schedules a save alarm, and the saved copy survives sleep and wake", async () => {
    const { roomId, ws } = await newRoomWithSocket();
    const client = await clientFor(roomId);
    const patternId = (await serverProject(roomId)).patterns[0]!.id;
    client.commands.setSteps(patternId, 0, [0, 4, 8, 12].map((step) => ({ step, on: true })));
    for (const u of client.take()) ws.send(updateMessage(u));
    await settle();
    expect((await serverProject(roomId)).patterns[0]!.notes).toHaveLength(4);

    // The save is an alarm, not a timer: the room can sleep between edits (issue #427).
    expect(await runDurableObjectAlarm(stubFor(roomId))).toBe(true);
    await evictDurableObject(stubFor(roomId), { webSockets: "hibernate" });
    expect((await serverProject(roomId)).patterns[0]!.notes).toHaveLength(4);
    ws.close();
  });

  it("a project over 2 MB is saved (in parts) and comes back whole after sleep", async () => {
    const { roomId, ws } = await newRoomWithSocket();
    // About 2.4 MB: 9 patterns of 4,000 notes each, written straight into the room's document.
    const size = await inRoom(roomId, (room) => {
      room.document.transact(() => {
        for (let p = 0; p < 9; p++) {
          const pattern = insertPattern(room.document, `big${p}`, `Big ${p}`, 1_800_000_000_000 + p);
          const notes = getNotes(pattern)!;
          for (let i = 0; i < 4000; i++)
            notes.set(`n${p}_${String(i).padStart(16, "0")}`, { ch: 0, tick: (i % 64) * 240, len: 240, pitch: i % 128, vel: 1 + (i % 127) });
        }
      });
      return Y.encodeStateAsUpdate(room.document).byteLength;
    });
    expect(size).toBeGreaterThan(2 * 1024 * 1024); // past the old wall
    expect(await runDurableObjectAlarm(stubFor(roomId))).toBe(true);
    await evictDurableObject(stubFor(roomId), { webSockets: "hibernate" });
    const project = await serverProject(roomId);
    expect(project.patterns.filter((p) => p.id.startsWith("big")).map((p) => p.notes.length)).toEqual(Array(9).fill(4000));
    ws.close();
  });

  it("the last person leaving saves immediately, even if the room is then killed", async () => {
    const { roomId, ws } = await newRoomWithSocket();
    const client = await clientFor(roomId);
    const patternId = (await serverProject(roomId)).patterns[0]!.id;
    client.commands.setSteps(patternId, 1, [{ step: 4, on: true }]);
    for (const u of client.take()) ws.send(updateMessage(u));
    await settle();
    ws.close(1000, "bye");
    await settle();
    await abortAllDurableObjects(); // in-memory state is gone; only what was saved remains
    expect((await serverProject(roomId)).patterns[0]!.notes).toHaveLength(1);
  });
});

describe("repair and limits", () => {
  it("invalid values from a browser are repaired on the server", async () => {
    const { roomId, ws } = await newRoomWithSocket();
    const client = await clientFor(roomId);
    getMeta(client.doc).set("bpm", 9000);
    client.doc.getMap("junk").set("x", 1);
    for (const u of client.take()) ws.send(updateMessage(u));
    await settle();
    const bpm = await inRoom(roomId, (room) => getMeta(room.document).get("bpm"));
    expect(bpm).toBe(240);
    ws.close();
  });

  it("Arrangement clips, channel settings and muted notes are kept; bad ones are repaired", async () => {
    const { roomId, ws } = await newRoomWithSocket();
    const client = await clientFor(roomId);
    const patternId = (await serverProject(roomId)).patterns[0]!.id;
    const [clipId] = client.commands.addClips([{ pattern: patternId, track: 1, tick: 3840, len: 7680 }]);
    client.commands.setChannel(3, { vol: 70, root: 48 });
    const noteId = client.commands.addNote(patternId, { ch: 4, tick: 0, len: 960, pitch: 60, mute: true });
    client.doc.getMap("clips").set("bad", { pattern: "missing", track: 0, tick: 0, len: 1 });
    client.doc.getMap("channels").set("0.vol", 9000);
    for (const u of client.take()) ws.send(updateMessage(u));
    await settle();
    const project = await serverProject(roomId);
    expect(project.clips).toEqual([{ id: clipId, clip: { pattern: patternId, track: 1, tick: 3840, len: 7680 } }]);
    expect(project.channels.find((c) => c.ch === 3)).toMatchObject({ vol: 70, root: 48 });
    expect(project.channels.find((c) => c.ch === 0)!.vol).toBe(125);
    expect(project.patterns[0]!.notes.find((n) => n.id === noteId)!.note.mute).toBe(true);
    ws.close();
  });

  it("an added channel and its notes survive the server; a deleted one is kept, flagged", async () => {
    const { roomId, ws } = await newRoomWithSocket();
    const client = await clientFor(roomId);
    const patternId = (await serverProject(roomId)).patterns[0]!.id;
    const ch = client.commands.addChannel("keys")!;
    client.commands.setSteps(patternId, ch, [{ step: 0, on: true }]);
    client.commands.deleteChannel(1);
    for (const u of client.take()) ws.send(updateMessage(u));
    await settle();
    const project = await serverProject(roomId);
    expect(project.channels.find((c) => c.ch === ch)).toMatchObject({ name: "Keys", instrument: "keys", deleted: null });
    expect(project.channels.find((c) => c.ch === 1)!.deleted).not.toBeNull();
    expect(project.patterns[0]!.notes.map((n) => n.note.ch)).toEqual([ch]);
    ws.close();
  });

  it("an oversized message closes with 4413 (too large), not 4400 (which makes the browser wipe its copy)", async () => {
    const { ws } = await newRoomWithSocket();
    const closed = new Promise<number>((resolve) => ws.addEventListener("close", (e) => resolve(e.code)));
    const big = new Uint8Array(1024 * 1024 + 100);
    big[0] = 0;
    big[1] = 2; // a sync "update" message, over the 1 MiB limit
    ws.send(big);
    expect(await closed).toBe(4413);
  });

  it("a 200 KB edit (a large duplicate) is accepted", async () => {
    const { roomId, secret, ws } = await newRoomWithSocket();
    const closed = new Promise<number>((resolve) => ws.addEventListener("close", (e) => resolve(e.code)));
    // A real Yjs update: 2,500 notes added to the pattern in one transaction.
    const doc = new Y.Doc();
    const before = Y.encodeStateVector(doc);
    seedProject(doc, "p_big", 1_800_000_000_000);
    const notes = getNotes(getPattern(doc, "p_big")!)!;
    doc.transact(() => {
      for (let i = 0; i < 2500; i++) notes.set(`n${String(i).padStart(19, "0")}`, { ch: 0, tick: (i % 64) * 240, len: 240, pitch: 36 + (i % 48), vel: 100 });
    });
    const update = Y.encodeStateAsUpdate(doc, before);
    expect(update.byteLength).toBeGreaterThan(64 * 1024);
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, 0);
    syncProtocol.writeUpdate(encoder, update);
    ws.send(encoding.toUint8Array(encoder));
    const outcome = await Promise.race([closed, new Promise<string>((r) => setTimeout(() => r("open"), 500))]);
    expect(outcome).toBe("open");
    ws.close();
    void roomId;
    void secret;
  });
});

describe("presence", () => {
  it("when a connection drops without saying goodbye, everyone else is told it left", async () => {
    const { roomId, secret, ws: first } = await newRoomWithSocket();
    const second = (await connect(roomId, await token(roomId, secret))).webSocket!;
    second.accept();
    // Binary messages arrive as Blobs in the Workers runtime.
    const seen: Promise<Uint8Array>[] = [];
    second.addEventListener("message", (e) =>
      seen.push(
        e.data instanceof Blob ? e.data.arrayBuffer().then((b) => new Uint8Array(b)) : Promise.resolve(new Uint8Array(e.data as ArrayBuffer)),
      ),
    );

    // The first connection announces itself...
    const doc = new Y.Doc();
    const awareness = new awarenessProtocol.Awareness(doc);
    awareness.setLocalState({ user: { id: "u_ada", name: "Ada", color: "pr-red" } });
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, 1); // awareness message
    encoding.writeVarUint8Array(enc, awarenessProtocol.encodeAwarenessUpdate(awareness, [doc.clientID]));
    first.send(encoding.toUint8Array(enc));
    await settle();

    // ...then drops, without sending an empty state first.
    first.close(1001, "gone");
    await settle();

    // The second connection hears an awareness update in which that client has no state.
    const other = new awarenessProtocol.Awareness(new Y.Doc());
    for (const msg of await Promise.all(seen)) {
      const dec = decoding.createDecoder(msg);
      if (decoding.readVarUint(dec) !== 1) continue;
      awarenessProtocol.applyAwarenessUpdate(other, decoding.readVarUint8Array(dec), null);
    }
    expect(seen.length).toBeGreaterThan(0);
    expect(other.getStates().has(doc.clientID)).toBe(false);
    expect(other.meta.has(doc.clientID)).toBe(true); // it was seen, then removed
    second.close();
  });

  it("a connection can't send presence for someone else's client id (finding 34)", async () => {
    const { roomId, secret, ws: ada } = await newRoomWithSocket();
    const mallory = (await connect(roomId, await token(roomId, secret))).webSocket!;
    mallory.accept();
    const send = (ws: WebSocket, awareness: awarenessProtocol.Awareness, ids: number[]) => {
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, 1);
      encoding.writeVarUint8Array(enc, awarenessProtocol.encodeAwarenessUpdate(awareness, ids));
      ws.send(encoding.toUint8Array(enc));
    };
    const adaDoc = new Y.Doc();
    const adaAwareness = new awarenessProtocol.Awareness(adaDoc);
    adaAwareness.setLocalState({ user: { id: "u_ada", name: "Ada", color: "pr-red" } });
    send(ada, adaAwareness, [adaDoc.clientID]);
    await settle();
    // Mallory announces herself, then sends a newer state under Ada's client id.
    const malDoc = new Y.Doc();
    const malAwareness = new awarenessProtocol.Awareness(malDoc);
    malAwareness.setLocalState({ user: { id: "u_mal", name: "Mal", color: "pr-blue" } });
    send(mallory, malAwareness, [malDoc.clientID]);
    await settle();
    const forged = new awarenessProtocol.Awareness(new Y.Doc());
    forged.clientID = adaDoc.clientID;
    forged.setLocalState({ user: { id: "u_ada", name: "Not Ada", color: "pr-red" } });
    forged.setLocalState({ user: { id: "u_ada", name: "Not Ada", color: "pr-red" } }); // a higher clock
    send(mallory, forged, [adaDoc.clientID]);
    await settle();
    const names = await inRoom(roomId, (room) => [...room.document.awareness.getStates().values()].map((st) => (st as { user?: { name?: string } }).user?.name));
    expect(names).toContain("Ada");
    expect(names).not.toContain("Not Ada");
    ada.close();
    mallory.close();
  });
});

describe("samples", () => {
  /** A tiny valid WAV header plus silence: enough for the server's check. */
  const wav = (extra = 0) => {
    const b = new Uint8Array(44 + 100 + extra);
    b.set([..."RIFF"].map((c) => c.charCodeAt(0)), 0);
    b.set([..."WAVE"].map((c) => c.charCodeAt(0)), 8);
    b[50] = extra % 256; // different content for different files
    return b;
  };
  const put = (roomId: string, t: string | null, body: Uint8Array, origin = ORIGIN) =>
    SELF.fetch(`${ORIGIN}/api/rooms/${roomId}/samples`, {
      method: "PUT",
      headers: { Origin: origin, ...(t ? { Authorization: `Bearer ${t}` } : {}) },
      body,
    });

  it("an uploaded sample is stored once by its hash and can be downloaded with a session", async () => {
    const { roomId, secret } = await createRoom();
    const t = await token(roomId, secret);
    const file = wav(7);
    const res = await put(roomId, t, file);
    expect(res.status).toBe(200);
    const { id, size } = (await res.json()) as { id: string; size: number };
    expect(id).toMatch(/^[0-9a-f]{64}$/);
    expect(size).toBe(file.byteLength);
    expect(((await (await put(roomId, t, file)).json()) as { id: string }).id).toBe(id); // same file, same id
    const got = await SELF.fetch(`${ORIGIN}/api/rooms/${roomId}/samples/${id}`, { headers: { Authorization: `Bearer ${t}` } });
    expect(got.status).toBe(200);
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(file);
  });

  it("refuses without a session, from another site, non-audio files, and files over 10 MB", async () => {
    const { roomId, secret } = await createRoom();
    const t = await token(roomId, secret);
    expect((await put(roomId, null, wav())).status).toBe(401);
    expect((await put(roomId, t, wav(), "https://evil.test")).status).toBe(403);
    expect((await put(roomId, t, new TextEncoder().encode("<html>not audio</html>"))).status).toBe(415);
    expect((await put(roomId, t, wav(10 * 1024 * 1024))).status).toBe(413);
    const other = await createRoom();
    const res = await SELF.fetch(`${ORIGIN}/api/rooms/${roomId}/samples/${"0".repeat(64)}`, {
      headers: { Authorization: `Bearer ${await token(other.roomId, other.secret)}` },
    });
    expect(res.status).toBe(401); // a token for another project
  });

  it("an upload must declare its size up front (finding 33)", async () => {
    const { roomId, secret } = await createRoom();
    const t = await token(roomId, secret);
    const body = new ReadableStream({
      start(c) {
        c.enqueue(wav(3));
        c.close();
      },
    });
    const res = await SELF.fetch(`${ORIGIN}/api/rooms/${roomId}/samples`, { method: "PUT", headers: { Origin: ORIGIN, Authorization: `Bearer ${t}` }, body, duplex: "half" } as RequestInit);
    expect(res.status).toBe(411);
  });

  it("frees stored files nothing uses (after a day), and keeps the ones the project or a backup uses", async () => {
    const { roomId, secret } = await createRoom();
    const t = await token(roomId, secret);
    const used = ((await (await put(roomId, t, wav(11))).json()) as { id: string }).id;
    const unused = ((await (await put(roomId, t, wav(12))).json()) as { id: string }).id;
    await inRoom(roomId, (room) => getSamples(room.document).set(used, { name: "Kick.wav", bytes: 155, ms: 10 }));
    const later = Date.now() + 2 * 24 * 60 * 60 * 1000;
    expect(await inRoom(roomId, (room) => room.freeUnusedSamples(later))).toBe(1);
    const get = (id: string) => SELF.fetch(`${ORIGIN}/api/rooms/${roomId}/samples/${id}`, { headers: { Authorization: `Bearer ${t}` } });
    expect((await get(used)).status).toBe(200);
    expect((await get(unused)).status).toBe(404);
    // Just uploaded: not freed yet, even if unused.
    const fresh = ((await (await put(roomId, t, wav(13))).json()) as { id: string }).id;
    expect(await inRoom(roomId, (room) => room.freeUnusedSamples())).toBe(0);
    expect((await get(fresh)).status).toBe(200);
  });
});

describe("abuse limits (finding 33)", () => {
  it("one address can create only so many projects an hour", async () => {
    const make = () => SELF.fetch(`${ORIGIN}/api/rooms`, { method: "POST", headers: { Origin: ORIGIN, "CF-Connecting-IP": "203.0.113.7" } });
    const statuses: number[] = [];
    for (let i = 0; i < 32; i++) statuses.push((await make()).status);
    expect(statuses.slice(0, 30).every((s) => s === 200)).toBe(true);
    expect(statuses.at(-1)).toBe(429);
    // Another address is unaffected.
    expect((await SELF.fetch(`${ORIGIN}/api/rooms`, { method: "POST", headers: { Origin: ORIGIN, "CF-Connecting-IP": "203.0.113.8" } })).status).toBe(200);
  });

  it("a text message closes the connection (only binary sync messages are used)", async () => {
    const { ws } = await newRoomWithSocket();
    const closed = new Promise<number>((resolve) => ws.addEventListener("close", (e) => resolve(e.code)));
    ws.send("hello");
    expect(await closed).toBe(1003);
  });
});

describe("backups", () => {
  it("lists backups and restores one as an edit: an older copy can't undo it, and the restore itself can be undone", async () => {
    const { roomId, secret } = await createRoom();
    const t = await token(roomId, secret);
    const auth = { Authorization: `Bearer ${t}`, Origin: ORIGIN, "Content-Type": "application/json" };
    const list = async () => {
      const res = await SELF.fetch(`${ORIGIN}/api/rooms/${roomId}/backups`, { headers: auth });
      expect(res.status).toBe(200);
      return ((await res.json()) as { backups: { at: number; bytes: number }[] }).backups;
    };
    const restore = (at: number) => SELF.fetch(`${ORIGIN}/api/rooms/${roomId}/restore`, { method: "POST", headers: auth, body: JSON.stringify({ at }) });
    // Creating the room stored the first backup (tempo 130); then the tempo changes.
    const [first] = await list();
    expect(first).toBeDefined();
    const bpm = () => serverProject(roomId).then((p) => p.bpm);
    const before = await bpm();
    await inRoom(roomId, (room) => getMeta(room.document).set("bpm", before + 20));
    // A browser that has the changed tempo (its local copy), from before the restore.
    const old = await serverState(roomId);
    expect((await restore(first!.at)).status).toBe(200);
    expect(await bpm()).toBe(before);
    // The older copy reconnects: Yjs merges it under the restore, which stands.
    await inRoom(roomId, (room) => Y.applyUpdate(room.document, old));
    expect(await bpm()).toBe(before);
    // The state just before the restore was backed up: restoring it undoes the restore.
    const newest = (await list())[0]!;
    expect(newest.at).toBeGreaterThan(first!.at);
    expect((await restore(newest.at)).status).toBe(200);
    expect(await bpm()).toBe(before + 20);
    // No session, no backups.
    expect((await SELF.fetch(`${ORIGIN}/api/rooms/${roomId}/backups`)).status).toBe(401);
    expect((await restore(12345)).status).toBe(404);
  });
});

describe("a new invite link (cross-check finding 36)", () => {
  it("replaces the secret: the old link and its tokens are refused, everyone is disconnected, the new link works", async () => {
    const { roomId, secret, ws } = await newRoomWithSocket();
    const closed = new Promise<number>((resolve) => ws.addEventListener("close", (e) => resolve(e.code)));
    const old = await token(roomId, secret);
    const rotate = (t: string, origin = ORIGIN) =>
      SELF.fetch(`${ORIGIN}/api/rooms/${roomId}/rotate`, { method: "POST", headers: { Origin: origin, Authorization: `Bearer ${t}` } });
    // Needs a session and the site's own origin.
    expect((await SELF.fetch(`${ORIGIN}/api/rooms/${roomId}/rotate`, { method: "POST", headers: { Origin: ORIGIN } })).status).toBe(401);
    expect((await rotate(old, "https://evil.test")).status).toBe(403);
    const res = await rotate(old);
    expect(res.status).toBe(200);
    const { secret: fresh } = (await res.json()) as { secret: string };
    expect(fresh).not.toBe(secret);
    // The open connection was closed with "link changed".
    expect(await closed).toBe(4401);
    // The old link no longer gives a session; the old token is refused by the room's HTTP API and
    // its sync connection is closed at once.
    const again = await SELF.fetch(`${ORIGIN}/api/rooms/${roomId}/session`, {
      method: "POST",
      headers: { Origin: ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify({ secret }),
    });
    expect(again.status).toBe(403);
    expect((await SELF.fetch(`${ORIGIN}/api/rooms/${roomId}/backups`, { headers: { Authorization: `Bearer ${old}` } })).status).toBe(401);
    const stale = (await connect(roomId, old)).webSocket!;
    const staleClosed = new Promise<number>((resolve) => stale.addEventListener("close", (e) => resolve(e.code)));
    stale.accept();
    expect(await staleClosed).toBe(4401);
    // The new link works.
    const t = await token(roomId, fresh);
    expect((await SELF.fetch(`${ORIGIN}/api/rooms/${roomId}/backups`, { headers: { Authorization: `Bearer ${t}` } })).status).toBe(200);
    const ok = await connect(roomId, t);
    expect(ok.status).toBe(101);
    ok.webSocket!.accept();
    ok.webSocket!.close();
  });
});
