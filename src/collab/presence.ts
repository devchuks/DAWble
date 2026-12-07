/**
 * Presence, browser side (docs/04-collaboration.md#presence).
 *
 * - Our state: who we are, what we're looking at, our transport, notes we're holding or dragging.
 * - Heartbeat: y-partyserver turns off Yjs's own presence timeout, so we bump `hb` every 15 s
 *   (5 s while playing) and hide peers we haven't heard from in 45 s.
 * - We clear our state on `pagehide`, so partners see us leave at once.
 * - Remote presence is sanitised again here before anything is drawn.
 * - Colours: everyone is drawn in the colour they publish, on every screen. If two people pick the
 *   same one, the person whose user id sorts later switches to a free colour for this session (and
 *   is told), then switches back once their own choice is free again. Both screens apply the same
 *   rule, so they always agree on who is which colour.
 */
import { useRef, useSyncExternalStore } from "react";
import type { Awareness } from "y-protocols/awareness";
import { fitPresence, MAX_HOLD_IDS,
  PRESENCE_COLORS,
  sanitizePresence,
  type DragClip,
  type DragNote,
  type Presence,
  type PresenceColor,
} from "../../shared/presence";
import type { ChannelIndex } from "../../shared/schema";
import type { Identity } from "./identity";

const HEARTBEAT_MS = 15_000;
const HEARTBEAT_PLAYING_MS = 5_000;
const STALE_MS = 45_000;
const DRAG_MS = 50;

export interface Peer {
  readonly clientId: number;
  readonly presence: Presence;
  /** The colour they publish (the same on every screen). */
  readonly color: PresenceColor;
  /** performance.now() when their transport last changed, for extrapolating their playhead. */
  readonly transportAt: number;
}

type Listener = () => void;

export class PresenceClient {
  private state: Presence;
  private peers: readonly Peer[] = [];
  private readonly lastSeen = new Map<number, number>();
  private readonly transportAt = new Map<number, { key: string; at: number }>();
  private readonly listeners = new Set<Listener>();
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private readonly staleTimer: ReturnType<typeof setInterval>;
  private throttleTimer: ReturnType<typeof setTimeout> | null = null;
  /** Drag, hover and selection changes, sent together at most every 50 ms. */
  private pending: Partial<Pick<Presence, "drag" | "hover" | "select" | "clipDrag" | "pointer">> = {};
  /** Last cue seq seen from each partner (by user id), so each cue is applied once. */
  private readonly cueSeen = new Map<string, number>();
  private cueSeq = 0;
  /** Play-together events: an invitation arrived, it was declined, it started or ended. */
  onLink: ((event: "invited" | "declined" | "started" | "ended", peer: string) => void) | null = null;
  /** A transport command from the partner you're playing together with. */
  onCue: ((cue: NonNullable<Presence["cue"]>, from: Peer) => void) | null = null;
  /** The colour you picked; your published colour differs only while a partner has it. */
  private chosen: PresenceColor;
  /** Called when your colour is switched because a partner already has it. */
  onColorTaken: ((by: string, now: PresenceColor) => void) | null = null;

  constructor(
    private readonly awareness: Awareness,
    identity: Identity,
  ) {
    this.state = {
      user: { id: identity.id, name: identity.name, color: identity.color },
      view: { patternId: null, ch: null },
      transport: { playing: false, patternId: null, song: false, bpm: 120, loopTicks: 3840, tick: 0 },
      hold: null,
      drag: null,
      clipHold: null,
      clipDrag: null,
      hover: null,
      where: null,
      pointer: null,
      select: null,
      link: null,
      cue: null,
      hb: 0,
    };
    this.chosen = identity.color;
    awareness.setLocalState(this.state);
    awareness.on("change", this.onChange);
    this.startHeartbeat(HEARTBEAT_MS);
    this.staleTimer = setInterval(() => this.rebuild(), 5_000);
    window.addEventListener("pagehide", this.onPageHide);
  }

  private readonly onPageHide = () => this.awareness.setLocalState(null);

  private readonly onChange = ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }) => {
    const now = performance.now();
    for (const id of [...added, ...updated]) this.lastSeen.set(id, now);
    for (const id of removed) {
      this.lastSeen.delete(id);
      this.transportAt.delete(id);
    }
    this.rebuild();
  };

  /** What each peer's presence said last time, minus the heartbeat: unchanged peers keep their object. */
  private readonly signatures = new WeakMap<Peer, string>();

  private rebuild() {
    const now = performance.now();
    const self = this.awareness.clientID;
    const previous = new Map(this.peers.map((p) => [p.clientId, p]));
    const next: Peer[] = [];
    for (const [clientId, raw] of this.awareness.getStates()) {
      if (clientId === self) continue;
      if (now - (this.lastSeen.get(clientId) ?? now) > STALE_MS) continue;
      const presence = sanitizePresence(raw);
      if (!presence || presence.user.id === this.state.user.id) continue;
      const key = JSON.stringify(presence.transport);
      const prev = this.transportAt.get(clientId);
      const at = prev && prev.key === key ? prev.at : now;
      this.transportAt.set(clientId, { key, at });
      // The same Peer object while nothing but the heartbeat changed, so screens don't redraw
      // for it (cross-check finding 26).
      const signature = JSON.stringify({ ...presence, hb: 0 });
      const old = previous.get(clientId);
      if (old && old.transportAt === at && this.signatures.get(old) === signature) next.push(old);
      else {
        const peer: Peer = { clientId, presence, color: presence.user.color, transportAt: at };
        this.signatures.set(peer, signature);
        next.push(peer);
      }
    }
    // Nothing changed: same array, nobody told.
    if (next.length === this.peers.length && next.every((p, i) => p === this.peers[i])) return;
    this.peers = next;
    this.resolveColor(next);
    this.resolveLink(next);
    this.listeners.forEach((l) => l());
  }

  private resolveColor(peers: readonly Peer[]) {
    const me = this.state.user;
    const usedByPeers = new Set(peers.map((p) => p.presence.user.color));
    let want: PresenceColor = this.chosen;
    const owner = peers.find((p) => p.presence.user.color === this.chosen && p.presence.user.id < me.id);
    if (owner) {
      // Keep a colour we already switched to if it's still free, so we don't hop around.
      want = me.color !== this.chosen && !usedByPeers.has(me.color)
        ? me.color
        : (PRESENCE_COLORS.find((c) => !usedByPeers.has(c)) ?? this.chosen);
    }
    if (want === me.color) return;
    this.publish({ user: { ...me, color: want } });
    if (owner && want !== this.chosen) this.onColorTaken?.(owner.presence.user.name, want);
  }

  /** The partner you're playing together with: both sides say "on" about each other. */
  linkedPeer(peers: readonly Peer[] = this.peers): Peer | undefined {
    const mine = this.state.link;
    if (mine?.state !== "on") return undefined;
    return peers.find(
      (p) =>
        p.presence.user.id === mine.with &&
        p.presence.link?.with === this.state.user.id &&
        p.presence.link.state === "on",
    );
  }

  /** A partner asking you to play together, if any. */
  invitation(peers: readonly Peer[] = this.peers): Peer | undefined {
    return peers.find(
      (p) => p.presence.link?.with === this.state.user.id && p.presence.link.state === "ask" && this.state.link?.state !== "on",
    );
  }

  private resolveLink(peers: readonly Peer[]) {
    const me = this.state.user.id;
    const mine = this.state.link;
    // Cues: apply each new one from the linked partner once.
    const linked = this.linkedPeer(peers);
    for (const p of peers) {
      // No cue yet counts as seq 0, so their first cue is new. A cue already there when we first
      // see someone is old (from before we linked) and is skipped.
      const cue = p.presence.cue;
      const seq = cue?.seq ?? 0;
      const seen = this.cueSeen.get(p.presence.user.id);
      this.cueSeen.set(p.presence.user.id, seq);
      if (cue && p === linked && seen !== undefined && seq > seen) this.onCue?.(cue, p);
    }
    for (const p of peers) {
      const theirs = p.presence.link;
      if (theirs?.with === me && theirs.state === "ask" && !this.invited.has(p.presence.user.id)) {
        this.invited.add(p.presence.user.id);
        if (mine?.state !== "on") this.onLink?.("invited", p.presence.user.name);
      }
      if (theirs?.with !== me || theirs.state !== "ask") this.invited.delete(p.presence.user.id);
    }
    if (!mine) return;
    const partner = peers.find((p) => p.presence.user.id === mine.with);
    const theirs = partner?.presence.link;
    const name = partner?.presence.user.name ?? "Your partner";
    if (mine.state === "ask" && theirs?.with === me && theirs.state === "on") {
      this.publish({ link: { with: mine.with, state: "on" } });
      this.onLink?.("started", name);
    } else if (mine.state === "ask" && theirs?.with === me && theirs.state === "no") {
      this.publish({ link: null });
      this.onLink?.("declined", name);
    } else if (mine.state === "on" && (!partner || theirs?.with !== me || theirs.state === "no")) {
      // They left, stopped, or switched to someone else. "ask" from them is the handshake catching up.
      this.publish({ link: null });
      this.onLink?.("ended", name);
    } else if (mine.state === "no" && theirs?.with !== me) {
      this.publish({ link: null });
    }
  }

  private readonly invited = new Set<string>();

  /** Invite a partner to play together. */
  askLink(userId: string) {
    this.publish({ link: { with: userId, state: "ask" } });
  }

  /** Accept a partner's invitation. */
  acceptLink(userId: string) {
    this.publish({ link: { with: userId, state: "on" } });
    const p = this.peers.find((x) => x.presence.user.id === userId);
    if (p) this.cueSeen.set(userId, p.presence.cue?.seq ?? 0);
    this.onLink?.("started", p?.presence.user.name ?? "Your partner");
  }

  declineLink(userId: string) {
    this.publish({ link: { with: userId, state: "no" } });
  }

  /** Stop playing together (or withdraw an invitation). */
  endLink() {
    if (this.state.link) this.publish({ link: null });
  }

  /** Sends a transport command to the linked partner. */
  sendCue(cue: Omit<NonNullable<Presence["cue"]>, "seq">) {
    this.cueSeq = Math.max(this.cueSeq, this.state.cue?.seq ?? 0) + 1;
    this.publish({ cue: { seq: this.cueSeq, ...cue } });
  }

  readonly subscribe = (listener: Listener) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  readonly getPeers = () => this.peers;

  get self(): Presence {
    return this.state;
  }

  private publish(patch: Partial<Presence>) {
    this.state = { ...this.state, ...patch };
    // Never more than the server accepts (a too-large presence would close the connection).
    this.awareness.setLocalState(fitPresence(this.state));
  }

  private startHeartbeat(ms: number) {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = setInterval(() => this.publish({ hb: this.state.hb + 1 }), ms);
  }

  setIdentity(identity: Identity) {
    this.chosen = identity.color;
    this.publish({ user: { id: identity.id, name: identity.name, color: identity.color } });
    this.rebuild();
  }

  setView(patternId: string | null, ch: ChannelIndex | null) {
    const v = this.state.view;
    if (v.patternId !== patternId || v.ch !== ch) this.publish({ view: { patternId, ch } });
  }

  setTransport(transport: Presence["transport"]) {
    const t = this.state.transport;
    const same =
      t.playing === transport.playing &&
      t.patternId === transport.patternId &&
      t.bpm === transport.bpm &&
      t.loopTicks === transport.loopTicks &&
      Math.abs(t.tick - transport.tick) < 1;
    if (same) return;
    if (t.playing !== transport.playing) this.startHeartbeat(transport.playing ? HEARTBEAT_PLAYING_MS : HEARTBEAT_MS);
    this.publish({ transport });
  }

  /** Sent immediately on press: the notes are locked for everyone else until release. */
  setHold(patternId: string, ch: ChannelIndex, noteIds: readonly string[]) {
    this.publish({ hold: noteIds.length > MAX_HOLD_IDS ? { patternId, ch, noteIds: [] } : { patternId, noteIds } });
  }

  private throttle(patch: Partial<Pick<Presence, "drag" | "hover" | "select" | "clipDrag" | "pointer">>) {
    this.pending = { ...this.pending, ...patch };
    if (this.throttleTimer) return;
    this.throttleTimer = setTimeout(() => {
      this.throttleTimer = null;
      const next = this.pending;
      this.pending = {};
      const changed = (Object.keys(next) as (keyof typeof next)[]).some(
        (k) => JSON.stringify(next[k]) !== JSON.stringify(this.state[k]),
      );
      if (changed) this.publish(next);
    }, DRAG_MS);
  }

  /** Live drag preview, at most 20 updates a second. */
  setDrag(patternId: string, ch: ChannelIndex, notes: readonly DragNote[]) {
    this.throttle({ drag: { patternId, ch, notes: notes.slice(0, 128) } });
  }

  /** Sent immediately on press: these Arrangement clips are locked for everyone else until release. */
  setClipHold(clipIds: readonly string[]) {
    this.publish({ clipHold: clipIds.length ? { clipIds: clipIds.slice(0, 256) } : null });
  }

  /** Live preview of clips being moved, resized or placed, at most 20 updates a second. */
  setClipDrag(clips: readonly DragClip[]) {
    this.throttle({ clipDrag: { clips: clips.slice(0, 128) } });
  }

  /** Where your pointer is, for partners' outlines; null when it leaves the editors. */
  setHover(hover: Presence["hover"]) {
    this.throttle({ hover });
  }

  /** The panel your pointer is in; sent at once, and only when it changes. */
  setWhere(where: Presence["where"]) {
    if (where !== this.state.where) this.publish({ where });
  }

  /** Your pointer in a panel's content coordinates (or null), at most 20 updates a second. */
  setPointer(pointer: Presence["pointer"]) {
    this.throttle({ pointer });
  }

  /** Your selected Piano Roll notes. */
  setSelection(patternId: string, noteIds: readonly string[]) {
    this.throttle({ select: noteIds.length ? { patternId, noteIds: noteIds.slice(0, 256) } : null });
  }

  /** Releases the hold and clears the drag preview (pointer-up, cancel, blur, Escape). */
  release() {
    if ("drag" in this.pending || "clipDrag" in this.pending) {
      const rest = { ...this.pending };
      delete rest.drag;
      delete rest.clipDrag;
      this.pending = rest;
    }
    if (this.state.hold || this.state.drag || this.state.clipHold || this.state.clipDrag)
      this.publish({ hold: null, drag: null, clipHold: null, clipDrag: null });
  }

  destroy() {
    this.release();
    if (this.throttleTimer) clearTimeout(this.throttleTimer);
    if (this.heartbeat) clearInterval(this.heartbeat);
    clearInterval(this.staleTimer);
    window.removeEventListener("pagehide", this.onPageHide);
    this.awareness.off("change", this.onChange);
    this.awareness.setLocalState(null);
    this.listeners.clear();
  }
}

/** Ids of Arrangement clips a peer is holding (the same lock, for clips). */
export function clipsHeldBy(peers: readonly Peer[]): Map<string, Peer> {
  const held = new Map<string, Peer>();
  for (const peer of peers) for (const id of peer.presence.clipHold?.clipIds ?? []) held.set(id, peer);
  return held;
}

/**
 * The peers, as the same array until what `pick` takes from them changes: a panel redraws for
 * presence it shows (its holds, drags, pointers), not for a partner's pointer in another panel
 * (cross-check finding 26).
 */
export function usePeersBy(peers: readonly Peer[], pick: (p: Peer) => unknown): readonly Peer[] {
  const ref = useRef<{ signature: string; peers: readonly Peer[] } | null>(null);
  const signature = JSON.stringify(peers.map((p) => [p.clientId, p.color, p.presence.user.name, pick(p)]));
  if (!ref.current || ref.current.signature !== signature) ref.current = { signature, peers };
  return ref.current.peers;
}

/** Ids of notes a peer is holding in a pattern (for the "being edited by" lock). */
export function heldBy(peers: readonly Peer[], patternId: string, notes: readonly { id: string; note: { ch: ChannelIndex } }[]): Map<string, Peer> {
  const held = new Map<string, Peer>();
  for (const peer of peers) {
    const hold = peer.presence.hold;
    if (hold?.patternId !== patternId) continue;
    for (const id of hold.noteIds) held.set(id, peer);
    if (hold.ch !== undefined) for (const { id, note } of notes) if (note.ch === hold.ch) held.set(id, peer);
  }
  return held;
}

const NO_PEERS: readonly Peer[] = [];
const noSubscribe = () => () => {};

/** Live list of partners in the room (empty for a project saved only on this device). */
export function usePeers(presence: PresenceClient | undefined): readonly Peer[] {
  return useSyncExternalStore(presence?.subscribe ?? noSubscribe, presence?.getPeers ?? (() => NO_PEERS));
}
