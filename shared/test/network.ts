/**
 * In-memory network of Yjs peers for tests, modelled on Yjs's own TestConnector:
 * - each sender→receiver pair is a first-in-first-out queue;
 * - delivery across pairs can happen in any order;
 * - disconnecting drops queued messages; reconnecting re-syncs with state vectors.
 * Client IDs are fixed (1..n) because Yjs breaks ties by clientID; random IDs would make
 * failures impossible to replay.
 */
import * as Y from "yjs";
import { createCommands, type Commands } from "../commands";
import { createUndoManager, type UndoManager } from "../undo";

export const REMOTE = Object.freeze({ tag: "test-remote" });

export interface Peer {
  readonly index: number;
  readonly doc: Y.Doc;
  readonly commands: Commands;
  readonly undo: UndoManager;
  online: boolean;
}

export class Network {
  readonly peers: Peer[];
  private readonly queues = new Map<string, Uint8Array[]>();
  private clock = 1_700_000_000_000;

  constructor(count: number) {
    this.peers = Array.from({ length: count }, (_, index) => {
      const doc = new Y.Doc();
      doc.clientID = index + 1;
      let counter = 0;
      const peer: Peer = {
        index,
        doc,
        commands: createCommands(doc, {
          newId: () => `p${index}-${++counter}`,
          now: () => this.clock,
        }),
        undo: createUndoManager(doc, () => this.clock),
        online: true,
      };
      doc.on("update", (update: Uint8Array, origin: unknown) => {
        if (origin === REMOTE || !peer.online) return;
        for (const other of this.peers) {
          if (other.index !== index && other.online) this.queue(index, other.index).push(update);
        }
      });
      return peer;
    });
  }

  peer(i: number): Peer {
    const p = this.peers[i];
    if (!p) throw new Error(`No peer ${i}`);
    return p;
  }

  advanceClock(ms: number) {
    this.clock += ms;
  }

  now() {
    return this.clock;
  }

  private queue(from: number, to: number): Uint8Array[] {
    const key = `${from}->${to}`;
    let q = this.queues.get(key);
    if (!q) this.queues.set(key, (q = []));
    return q;
  }

  /** Delivers the oldest message on one pair. Returns false if that pair was empty. */
  deliver(from: number, to: number): boolean {
    const update = this.queue(from, to).shift();
    if (!update) return false;
    Y.applyUpdate(this.peer(to).doc, update, REMOTE);
    return true;
  }

  /** Delivers one message from a pseudo-randomly chosen non-empty pair. */
  deliverOne(pick: number): boolean {
    const pending = [...this.queues.entries()].filter(([, q]) => q.length > 0);
    if (!pending.length) return false;
    const [key] = pending[Math.abs(pick) % pending.length]!;
    const [from, to] = key.split("->").map(Number) as [number, number];
    return this.deliver(from, to);
  }

  /** Delivers everything until all queues are empty. */
  flush() {
    let moved = true;
    while (moved) {
      moved = false;
      for (const [key, q] of this.queues) {
        if (!q.length) continue;
        const [from, to] = key.split("->").map(Number) as [number, number];
        this.deliver(from, to);
        moved = true;
      }
    }
  }

  disconnect(i: number) {
    const peer = this.peer(i);
    if (!peer.online) return;
    peer.online = false;
    for (const key of this.queues.keys()) {
      const [from, to] = key.split("->").map(Number);
      if (from === i || to === i) this.queues.set(key, []);
    }
  }

  /** Reconnects and exchanges whatever each side is missing (the sync handshake). */
  reconnect(i: number) {
    const peer = this.peer(i);
    if (peer.online) return;
    peer.online = true;
    for (const other of this.peers) {
      if (other.index === i || !other.online) continue;
      const toPeer = Y.encodeStateAsUpdate(other.doc, Y.encodeStateVector(peer.doc));
      const toOther = Y.encodeStateAsUpdate(peer.doc, Y.encodeStateVector(other.doc));
      this.queue(other.index, i).push(toPeer);
      this.queue(i, other.index).push(toOther);
    }
  }

  /** Reconnects everyone and delivers everything. */
  settle() {
    this.peers.forEach((p) => this.reconnect(p.index));
    this.flush();
  }
}
