/**
 * Presence (Yjs awareness) shape and its sanitiser (docs/04-collaboration.md#presence).
 * Presence is self-asserted by each browser, so the server strips anything unexpected before
 * relaying it, and the client sanitises again before drawing it.
 */
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { cutText } from "./model/fields";
import {
  INSERTS,
  MAX_PATTERN_TICKS,
  PITCH_MAX,
  SONG_MAX_TICKS,
  TRACK_COUNT,
  USER_NAME_MAX,
  isChannelIndex,
  type ChannelIndex,
} from "./schema";

export const PRESENCE_COLORS = [
  "pr-red",
  "pr-yellow",
  "pr-green",
  "pr-cyan",
  "pr-blue",
  "pr-magenta",
] as const;

/** Names from before the colours were spread apart (26 Nov 2026), mapped to the nearest new one. */
export const RENAMED_COLORS: Readonly<Record<string, string>> = {
  "pr-pink": "pr-red",
  "pr-mint": "pr-green",
  "pr-gold": "pr-yellow",
};

/** The display name of a presence colour: "pr-cyan" → "cyan". */
export const colorName = (c: string) => c.replace("pr-", "");
export type PresenceColor = (typeof PRESENCE_COLORS)[number];

/** The panels a person can be in; partners' chips say which ("in Mixer"). */
export const PRESENCE_PANELS = ["arrangement", "sequencer", "pianoroll", "mixer", "browser", "patterns", "settings"] as const;
export type PresencePanel = (typeof PRESENCE_PANELS)[number];

/** Panels that draw partners' pointers. */
export const POINTER_PANELS = ["arrangement", "sequencer", "pianoroll", "mixer"] as const;
export type PointerPanel = (typeof POINTER_PANELS)[number];

/**
 * A pointer in a panel's own content coordinates, so partners see it on the same tick, track,
 * note or strip whatever their zoom, scroll or screen size:
 * - arrangement: x = tick, y = track (fractional, 0 = top of track 1)
 * - pianoroll: x = tick, y = pitch (fractional, row p spans p to p + 1), in `patternId`
 * - sequencer: x = step (fractional; below 0 is the channel name column), y = 0–1 down the row of `ch`
 * - mixer: x = strip (fractional; 0 is Master), y = 0–1 down the strip
 */
export interface PresencePointer {
  readonly panel: PointerPanel;
  readonly x: number;
  readonly y: number;
  readonly patternId: string | null;
  readonly ch: ChannelIndex | null;
}

/** Steps to the left of step 1 a Sequencer pointer can be (the channel name column). */
export const POINTER_NAME_STEPS = 16;

export interface DragNote {
  readonly id: string;
  readonly tick: number;
  readonly pitch: number;
  readonly len: number;
  readonly vel: number;
}

/** A clip as previewed while a partner drags or places it. */
export interface DragClip {
  readonly id: string;
  /** The pattern, for a pattern clip; "" for an audio clip. */
  readonly pattern: string;
  readonly track: number;
  readonly tick: number;
  readonly len: number;
}

export interface Presence {
  readonly user: { readonly id: string; readonly name: string; readonly color: PresenceColor };
  readonly view: { readonly patternId: string | null; readonly ch: ChannelIndex | null };
  readonly transport: {
    readonly playing: boolean;
    readonly patternId: string | null;
    /** Playing the song (Arrangement); then patternId is null and ticks count from the song start. */
    readonly song: boolean;
    readonly bpm: number;
    readonly loopTicks: number;
    /** Loop tick at the moment this was sent; receivers extrapolate from their receive time. */
    readonly tick: number;
  };
  /** Notes the user is pressing on right now: locked for everyone else. */
  readonly hold: { readonly patternId: string; readonly noteIds: readonly string[]; readonly ch?: ChannelIndex } | null;
  /** In-progress positions while dragging, at most ~20 updates a second. */
  readonly drag: {
    readonly patternId: string;
    readonly ch: ChannelIndex;
    readonly notes: readonly DragNote[];
  } | null;
  /**
   * Where the pointer is: a Piano Roll cell (pitch set) or a Sequencer step (pitch null).
   * Partners draw it as an outline in this person's colour.
   */
  readonly hover: {
    readonly patternId: string;
    readonly ch: ChannelIndex;
    readonly tick: number;
    readonly pitch: number | null;
  } | null;
  /** The panel the person's pointer was last in (kept when it leaves to the top bar). */
  readonly where: PresencePanel | null;
  /** Where the pointer is inside a panel that draws partners' pointers; null outside them. */
  readonly pointer: PresencePointer | null;
  /** Selected Piano Roll notes, outlined in this person's colour on partners' screens. */
  readonly select: { readonly patternId: string; readonly noteIds: readonly string[] } | null;
  /**
   * Play-together handshake with one partner (by user id): "ask" invites them, "on" accepts or
   * confirms, "no" declines. Linked when both sides say "on" about each other.
   */
  readonly link: { readonly with: string; readonly state: "ask" | "on" | "no" } | null;
  /**
   * Latest transport command while linked; partners apply each new `seq` once. `at` is server
   * time (ms) when `tick` should be heard, so both screens start together.
   */
  readonly cue: {
    readonly seq: number;
    readonly action: "play" | "pause" | "stop" | "seek";
    readonly patternId: string | null;
    /** The command is for the song (Arrangement) rather than a pattern. */
    readonly song: boolean;
    readonly tick: number;
    readonly at: number;
    /** Tempo the sender is playing at; it may arrive before the tempo change itself syncs. */
    readonly bpm: number;
  } | null;
  /** Arrangement clips the user is pressing on right now: locked for everyone else. */
  readonly clipHold: { readonly clipIds: readonly string[] } | null;
  /** In-progress clip positions while moving, resizing or placing, at most ~20 updates a second. */
  readonly clipDrag: { readonly clips: readonly DragClip[] } | null;
  /** Heartbeat counter, bumped every 15 s (5 s while playing) so peers know we're still here. */
  readonly hb: number;
}

const LINK_STATES = ["ask", "on", "no"] as const;
const CUE_ACTIONS = ["play", "pause", "stop", "seek"] as const;
const oneOf = <T extends string>(v: unknown, options: readonly T[]): T | null =>
  options.includes(v as T) ? (v as T) : null;

export const MAX_HOLD_IDS = 256;
const MAX_DRAG = 128;
const ID = /^[A-Za-z0-9_-]{1,40}$/;
const isId = (v: unknown): v is string => typeof v === "string" && ID.test(v);
const num = (v: unknown, lo: number, hi: number, fallback: number) =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;
const int = (v: unknown, lo: number, hi: number, fallback: number) =>
  Math.round(num(v, lo, hi, fallback));
const obj = (v: unknown): Record<string, unknown> | null =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
const channel = (v: unknown): ChannelIndex | null => (isChannelIndex(v) ? v : null);

/**
 * The most bytes of JSON a browser sends as its presence; the server allows 32 KB
 * (worker/room.ts LIMITS.awarenessBytes), so there is room for the message's own framing.
 */
export const PRESENCE_BUDGET = 24 * 1024;

/**
 * Trim selection outlines and drag previews to the budget. The hold itself must reach peers
 * intact so their edits do not remove notes under a drag.
 */
export function fitPresence(p: Presence): Presence {
  const size = (x: Presence) => JSON.stringify(x).length;
  let out = p;
  while (size(out) > PRESENCE_BUDGET) {
    if (out.select && out.select.noteIds.length) out = { ...out, select: out.select.noteIds.length > 1 ? { ...out.select, noteIds: out.select.noteIds.slice(0, out.select.noteIds.length >> 1) } : null };
    else if (out.drag && out.drag.notes.length) out = { ...out, drag: out.drag.notes.length > 1 ? { ...out.drag, notes: out.drag.notes.slice(0, out.drag.notes.length >> 1) } : null };
    else if (out.clipDrag && out.clipDrag.clips.length) out = { ...out, clipDrag: out.clipDrag.clips.length > 1 ? { clips: out.clipDrag.clips.slice(0, out.clipDrag.clips.length >> 1) } : null };
    else break;
  }
  return out;
}

/** Name shown for a user: trimmed, single spaces, at most 32 characters, plain text. */
export function cleanName(v: unknown): string {
  if (typeof v !== "string") return "Producer";
  // Drop control characters (below code point 32, and 127) so names render as plain text.
  const printable = [...v].filter((c) => c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127).join("");
  const name = cutText(printable.replace(/\s+/g, " ").trim(), USER_NAME_MAX).trim();
  return name || "Producer";
}

/** Rebuilds a presence object from untrusted input, keeping only known fields. Null if unusable. */
export function sanitizePresence(raw: unknown): Presence | null {
  const p = obj(raw);
  const user = obj(p?.user);
  if (!p || !user || !isId(user.id)) return null;
  const named = typeof user.color === "string" ? (RENAMED_COLORS[user.color] ?? user.color) : user.color;
  const color = PRESENCE_COLORS.includes(named as PresenceColor) ? (named as PresenceColor) : "pr-cyan";
  const view = obj(p.view);
  const transport = obj(p.transport);
  const hold = obj(p.hold);
  const drag = obj(p.drag);
  const hover = obj(p.hover);
  const select = obj(p.select);
  const link = obj(p.link);
  const cue = obj(p.cue);
  const clipHold = obj(p.clipHold);
  const clipDrag = obj(p.clipDrag);
  return {
    ...readWhere(p.where, p.pointer),
    user: { id: user.id, name: cleanName(user.name), color },
    view: { patternId: isId(view?.patternId) ? view.patternId : null, ch: channel(view?.ch) },
    transport: {
      playing: transport?.playing === true,
      patternId: isId(transport?.patternId) ? transport.patternId : null,
      song: transport?.song === true,
      bpm: num(transport?.bpm, 40, 240, 120),
      loopTicks: int(transport?.loopTicks, 1, SONG_MAX_TICKS, 3840),
      tick: num(transport?.tick, 0, SONG_MAX_TICKS, 0),
    },
    hold:
      hold && isId(hold.patternId) && Array.isArray(hold.noteIds)
        ? {
            patternId: hold.patternId,
            noteIds: hold.noteIds.filter(isId).slice(0, MAX_HOLD_IDS),
            ...(isChannelIndex(hold.ch) ? { ch: hold.ch } : {}),
          }
        : null,
    drag:
      drag && isId(drag.patternId) && channel(drag.ch) !== null && Array.isArray(drag.notes)
        ? {
            patternId: drag.patternId,
            ch: channel(drag.ch)!,
            notes: drag.notes
              .map(obj)
              .filter((n): n is Record<string, unknown> => n !== null && isId(n.id))
              .slice(0, MAX_DRAG)
              .map((n) => ({
                id: n.id as string,
                tick: int(n.tick, 0, MAX_PATTERN_TICKS - 1, 0),
                pitch: int(n.pitch, 0, PITCH_MAX, 60),
                len: int(n.len, 1, MAX_PATTERN_TICKS, 240),
                vel: int(n.vel, 1, 127, 100),
              })),
          }
        : null,
    hover:
      hover && isId(hover.patternId) && channel(hover.ch) !== null
        ? {
            patternId: hover.patternId,
            ch: channel(hover.ch)!,
            tick: int(hover.tick, 0, MAX_PATTERN_TICKS - 1, 0),
            pitch: hover.pitch === null ? null : int(hover.pitch, 0, PITCH_MAX, 60),
          }
        : null,
    select:
      select && isId(select.patternId) && Array.isArray(select.noteIds)
        ? { patternId: select.patternId, noteIds: select.noteIds.filter(isId).slice(0, MAX_HOLD_IDS) }
        : null,
    link:
      link && isId(link.with) && oneOf(link.state, LINK_STATES)
        ? { with: link.with, state: oneOf(link.state, LINK_STATES)! }
        : null,
    cue:
      cue && oneOf(cue.action, CUE_ACTIONS)
        ? {
            seq: int(cue.seq, 0, Number.MAX_SAFE_INTEGER, 0),
            action: oneOf(cue.action, CUE_ACTIONS)!,
            patternId: isId(cue.patternId) ? cue.patternId : null,
            song: cue.song === true,
            tick: num(cue.tick, 0, SONG_MAX_TICKS, 0),
            at: num(cue.at, 0, Number.MAX_SAFE_INTEGER, 0),
            bpm: num(cue.bpm, 40, 240, 120),
          }
        : null,
    clipHold:
      clipHold && Array.isArray(clipHold.clipIds)
        ? { clipIds: clipHold.clipIds.filter(isId).slice(0, MAX_HOLD_IDS) }
        : null,
    clipDrag:
      clipDrag && Array.isArray(clipDrag.clips)
        ? {
            clips: clipDrag.clips
              .map(obj)
              .filter((c): c is Record<string, unknown> => c !== null && isId(c.id) && (isId(c.pattern) || c.pattern === ""))
              .slice(0, MAX_DRAG)
              .map((c) => {
                const tick = int(c.tick, 0, SONG_MAX_TICKS - 1, 0);
                return {
                  id: c.id as string,
                  pattern: c.pattern as string,
                  track: int(c.track, 0, TRACK_COUNT - 1, 0),
                  tick,
                  len: int(c.len, 1, SONG_MAX_TICKS - tick, 3840),
                };
              }),
          }
        : null,
    hb: int(p.hb, 0, Number.MAX_SAFE_INTEGER, 0),
  };
}

const round2 = (v: number) => Math.round(v * 100) / 100;

/** The content range of each pointer panel: [x min, x max, y min, y max]. */
const POINTER_RANGE: Readonly<Record<PointerPanel, readonly [number, number, number, number]>> = {
  arrangement: [0, SONG_MAX_TICKS, 0, TRACK_COUNT],
  pianoroll: [0, MAX_PATTERN_TICKS, 0, PITCH_MAX + 1],
  sequencer: [-POINTER_NAME_STEPS, MAX_PATTERN_TICKS / 240, 0, 1],
  mixer: [0, INSERTS + 1, 0, 1],
};

function readWhere(rawWhere: unknown, rawPointer: unknown): { where: PresencePanel | null; pointer: PresencePointer | null } {
  const where = oneOf(rawWhere, PRESENCE_PANELS);
  const p = obj(rawPointer);
  const panel = oneOf(p?.panel, POINTER_PANELS);
  if (!p || !panel) return { where, pointer: null };
  const [x0, x1, y0, y1] = POINTER_RANGE[panel];
  const patternId = isId(p.patternId) ? p.patternId : null;
  const ch = channel(p.ch);
  // The Piano Roll's pointer means nothing without its pattern, the Sequencer's without its row.
  if ((panel === "pianoroll" && !patternId) || (panel === "sequencer" && ch === null)) return { where, pointer: null };
  return {
    where,
    pointer: {
      panel,
      x: round2(num(p.x, x0, x1, x0)),
      y: round2(num(p.y, y0, y1, y0)),
      patternId: panel === "pianoroll" || panel === "sequencer" ? patternId : null,
      ch: panel === "sequencer" ? ch : null,
    },
  };
}

/**
 * Rewrites a y-protocols awareness update with every state sanitised. Wire format: a count,
 * then per client: clientID, clock, and the state as a JSON string ("null" = left).
 * Returns null if the message can't be parsed.
 */
export function sanitizeAwarenessUpdate(update: Uint8Array, onlyClient?: number): Uint8Array | null {
  try {
    const decoder = decoding.createDecoder(update);
    const count = decoding.readVarUint(decoder);
    if (count > 64) return null;
    const kept: { clientId: number; clock: number; state: unknown }[] = [];
    for (let i = 0; i < count; i++) {
      const clientId = decoding.readVarUint(decoder);
      const clock = decoding.readVarUint(decoder);
      const json = decoding.readVarString(decoder);
      // A connection speaks only for its own client id (finding 34): states for others are dropped.
      if (onlyClient !== undefined && clientId !== onlyClient) continue;
      const parsed: unknown = JSON.parse(json);
      kept.push({ clientId, clock, state: parsed === null ? null : sanitizePresence(parsed) });
    }
    if (!kept.length) return null;
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, kept.length);
    for (const { clientId, clock, state } of kept) {
      encoding.writeVarUint(encoder, clientId);
      encoding.writeVarUint(encoder, clock);
      encoding.writeVarString(encoder, JSON.stringify(state));
    }
    return encoding.toUint8Array(encoder);
  } catch {
    return null;
  }
}

/** The first client id in an awareness update (what a connection announces itself as), or null. */
export function firstAwarenessClient(update: Uint8Array): number | null {
  try {
    const decoder = decoding.createDecoder(update);
    return decoding.readVarUint(decoder) > 0 ? decoding.readVarUint(decoder) : null;
  } catch {
    return null;
  }
}
