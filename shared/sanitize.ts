/**
 * Never trust the shared document: a partner's buggy or malicious browser can write anything.
 * - `read*` functions clamp values for local use (audio engine, UI). They never write.
 * - `isValid*` functions are strict and are what the server's repair step uses (M1).
 * See docs/05-server.md#repair-rules.
 */
import {
  isAuthorId,
  DEFAULT_LENGTH_STEPS,
  MAX_PATTERN_TICKS,
  PATTERN_NAME_MAX,
  PITCH_MAX,
  PITCH_MIN,
  VEL_DEFAULT,
  VEL_MAX,
  VEL_MIN,
  BUILTIN_CHANNELS,
  CHANNEL_COLORS,
  FINE_MAX,
  NOTE_PAN_MAX,
  DEFAULT_CHANNEL,
  isBuiltinChannel,
  isInstrument,
  SONG_MAX_TICKS,
  TRACK_COUNT,
  isChannelIndex,
  isLengthSteps,
  type ChannelField,
  type ChannelInfo,
  type ChannelKeyField,
  type Clip,
  CLIP_FADE_MAX_MS,
  CLIP_SPEED_MAX,
  CLIP_SPEED_MIN,
  INSERTS,
  CLIP_GAIN_MAX,
  CLIP_GAIN_MIN,
  SAMPLE_MAX_MS,
  isAudioClip,
  isAutoClip,
  MAX_AUTO_POINTS,
  type AutoPoint,
  type DeviceParams,
  type LengthSteps,
  type Note,
} from "./schema";
import { deviceSpec, paramSpec, readParam } from "./devices";
import { isSampleId } from "./audioFile";
import { parseAutoTarget } from "./automation";
import { cleanText, isValidValue, readNumber } from "./model/fields";
import { CHANNEL_FIELD_SPECS, META_FIELDS, TRACK_NAME_SPEC } from "./model/specs";
import { cutText } from "./model/fields";

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const isFiniteNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isWhole = (v: unknown, lo: number, hi: number): v is number =>
  Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi;

/** BPM rounded to 0.01 and clamped. Non-numbers fall back to the default. */
export const readBpm = (v: unknown): number => readNumber(META_FIELDS.bpm, v);

export function readPatternName(v: unknown, fallback = "Pattern"): string {
  if (typeof v !== "string") return fallback;
  const trimmed = cutText(v.trim(), PATTERN_NAME_MAX);
  return trimmed || fallback;
}

export function readLengthSteps(v: unknown): LengthSteps {
  return isLengthSteps(v) ? v : DEFAULT_LENGTH_STEPS;
}

export function readTimestamp(v: unknown): number | null {
  return isFiniteNumber(v) && v >= 0 ? v : null;
}

/**
 * Clamp a stored note for local use. Returns null only when it can't be a note at all
 * (not an object, unknown channel, or non-finite numbers).
 */
export function readNote(v: unknown): Note | null {
  if (typeof v !== "object" || v === null) return null;
  const n = v as Record<string, unknown>;
  if (!isChannelIndex(n.ch)) return null;
  const nums = [n.tick, n.len, n.pitch, n.vel];
  if (!nums.every(isFiniteNumber)) return null;
  const tick = clamp(Math.round(n.tick as number), 0, MAX_PATTERN_TICKS - 1);
  const note: Note = {
    ch: n.ch,
    tick,
    len: clamp(Math.round(n.len as number), 1, MAX_PATTERN_TICKS - tick),
    pitch: clamp(Math.round(n.pitch as number), PITCH_MIN, PITCH_MAX),
    vel: clamp(Math.round(n.vel as number), VEL_MIN, VEL_MAX),
  };
  const pan = isFiniteNumber(n.pan) ? clamp(Math.round(n.pan), -NOTE_PAN_MAX, NOTE_PAN_MAX) : 0;
  const fine = isFiniteNumber(n.fine) ? clamp(Math.round(n.fine), -FINE_MAX, FINE_MAX) : 0;
  return {
    ...note,
    ...(n.mute === true ? { mute: true as const } : {}),
    ...(n.step === true ? { step: true as const } : {}),
    ...(pan ? { pan } : {}),
    ...(fine ? { fine } : {}),
    ...(n.slide === true ? { slide: true as const } : {}),
    ...(n.porta === true ? { porta: true as const } : {}),
    ...author(n.by),
  };
}

/** `{ by }` when it is a valid author id; nothing otherwise (repair clears a bad one, keeping the item). */
const author = (by: unknown): { by?: string } => (isAuthorId(by) ? { by } : {});

/** Strict check: exactly the fields of a note, each a whole number in range; `mute` only as true. */
export function isValidNote(v: unknown): v is Note {
  if (typeof v !== "object" || v === null) return false;
  const n = v as Record<string, unknown>;
  const keys = Object.keys(n);
  const optional = ["mute", "step", "by", "pan", "fine", "slide", "porta"].filter((k) => k in n).length;
  if (keys.length !== 5 + optional || ("mute" in n && n.mute !== true)) return false;
  if ("step" in n && n.step !== true) return false;
  if ("slide" in n && n.slide !== true) return false;
  if ("porta" in n && n.porta !== true) return false;
  if ("pan" in n && (!isWhole(n.pan, -NOTE_PAN_MAX, NOTE_PAN_MAX) || n.pan === 0)) return false;
  if ("fine" in n && (!isWhole(n.fine, -FINE_MAX, FINE_MAX) || n.fine === 0)) return false;
  if ("by" in n && !isAuthorId(n.by)) return false;
  return (
    isChannelIndex(n.ch) &&
    isWhole(n.tick, 0, MAX_PATTERN_TICKS - 1) &&
    isWhole(n.len, 1, MAX_PATTERN_TICKS) &&
    (n.tick as number) + (n.len as number) <= MAX_PATTERN_TICKS &&
    isWhole(n.pitch, PITCH_MIN, PITCH_MAX) &&
    isWhole(n.vel, VEL_MIN, VEL_MAX)
  );
}

/** Build a note from user input, clamping everything. Used by commands before writing. */
export function makeNote(input: {
  ch: number;
  tick: number;
  len: number;
  pitch: number;
  vel?: number;
  mute?: boolean;
  step?: boolean;
  pan?: number;
  fine?: number;
  slide?: boolean;
  porta?: boolean;
  by?: string;
}): Note | null {
  return readNote({ ...input, vel: input.vel ?? VEL_DEFAULT });
}

export const sameNote = (a: Note, b: Note) =>
  a.ch === b.ch &&
  a.tick === b.tick &&
  a.len === b.len &&
  a.pitch === b.pitch &&
  a.vel === b.vel &&
  (a.mute === true) === (b.mute === true) &&
  (a.step === true) === (b.step === true) &&
  (a.pan ?? 0) === (b.pan ?? 0) &&
  (a.fine ?? 0) === (b.fine ?? 0) &&
  (a.slide === true) === (b.slide === true) &&
  (a.porta === true) === (b.porta === true) &&
  a.by === b.by;

// ---------- Channel settings ----------

/** One channel setting, rounded and clamped; anything unusable gives the default. */
export const readChannelField = (field: ChannelField, v: unknown): number => readNumber(CHANNEL_FIELD_SPECS[field], v);

export const isValidChannelField = (field: ChannelField, v: unknown) => isValidValue(CHANNEL_FIELD_SPECS[field], v);

/** `"3.vol"` → [3, "vol"]; null for any other key. */
export function parseChannelKey(key: string): [number, ChannelKeyField] | null {
  const m = /^(\d{1,10})\.(vol|pan|root|fine|cut|name|inst|col|order|del|smp|out|ac)$/.exec(key);
  if (!m) return null;
  const ch = Number(m[1]);
  return ch <= 2 ** 31 - 1 ? [ch, m[2] as ChannelKeyField] : null;
}

/** `"3.kick.decay"` → [3, "kick", "decay"] when that device has that parameter; null otherwise. */
export function parseChannelParamKey(key: string): [number, string, string] | null {
  const m = /^(\d{1,10})\.([a-z0-9]{1,16})\.([a-z0-9]{1,16})$/.exec(key);
  if (!m) return null;
  const ch = Number(m[1]);
  return ch <= 2 ** 31 - 1 && deviceSpec(m[2]!)?.kind === "instrument" && paramSpec(m[2]!, m[3]!) ? [ch, m[2]!, m[3]!] : null;
}

/** A channel name as typed: plain text, single spaces, at most 32 characters; "" if unusable. */
export const cleanChannelName = (v: unknown): string => cleanText(v, CHANNEL_FIELD_SPECS.name.max);

/** Strict check of one stored channel value (server repair). */
export const isValidChannelValue = (field: ChannelKeyField, v: unknown): boolean =>
  isValidValue(CHANNEL_FIELD_SPECS[field], v);

/**
 * Every channel, from the `channels` map's entries: the 5 built-in ones (whether or not anything
 * is stored for them) and every added one (it has an instrument). Defaults are filled in; deleted
 * channels are included with `deleted` set. Sorted by order, then id.
 */
const NO_PARAMS: DeviceParams = Object.freeze({});

export function readChannels(entries: Iterable<[string, unknown]>): ChannelInfo[] {
  const fields = new Map<number, Record<string, unknown>>();
  const params = new Map<number, Record<string, Record<string, number>>>();
  for (const b of BUILTIN_CHANNELS) fields.set(b.index, {});
  for (const [key, value] of entries) {
    const parsed = parseChannelKey(key);
    if (!parsed) {
      const param = parseChannelParamKey(key);
      if (param) {
        const [ch, device, id] = param;
        const byDevice = params.get(ch) ?? {};
        (byDevice[device] ??= {})[id] = readParam(paramSpec(device, id)!, value);
        params.set(ch, byDevice);
      }
      continue;
    }
    const f = fields.get(parsed[0]) ?? {};
    f[parsed[1]] = value;
    fields.set(parsed[0], f);
  }
  const out: ChannelInfo[] = [];
  for (const [ch, f] of fields) {
    const builtin = isBuiltinChannel(ch) ? BUILTIN_CHANNELS[ch] : undefined;
    if (!builtin && !isInstrument(f.inst)) continue;
    const settings = Object.fromEntries(
      (Object.keys(DEFAULT_CHANNEL) as ChannelField[]).map((k) => [k, readChannelField(k, f[k])]),
    ) as Record<ChannelField, number>;
    out.push({
      ch,
      ...settings,
      name: cleanChannelName(f.name) || builtin?.name || "Channel",
      instrument: isInstrument(f.inst) ? f.inst : builtin!.instrument,
      color: isWhole(f.col, 0, CHANNEL_COLORS - 1) ? f.col : ch % CHANNEL_COLORS,
      order: isFiniteNumber(f.order) ? f.order : ch,
      deleted: readTimestamp(f.del),
      params: params.get(ch) ?? NO_PARAMS,
      sample: isSampleId(f.smp) ? f.smp : null,
      ...(f.ac === 1 && f.inst === "sampler" ? { audioClip: true as const } : {}),
      out: isWhole(f.out, 0, INSERTS) ? f.out : 0,
    });
  }
  return out.sort((a, b) => a.order - b.order || a.ch - b.ch);
}

// ---------- Track names ----------

/** `"5"` → 5 for a track's key in the `tracks` map; null for any other key. */
export function parseTrackKey(key: string): number | null {
  if (!/^\d{1,2}$/.test(key)) return null;
  const t = Number(key);
  return t < TRACK_COUNT ? t : null;
}

/** A track name as typed: single spaces, trimmed, at most 32 characters; "" means no name. */
export const cleanTrackName = (v: unknown): string => cleanText(v, TRACK_NAME_SPEC.max);

export const isValidTrackName = (v: unknown) => isValidValue(TRACK_NAME_SPEC, v);

/** Every track's name from the `tracks` map (null = not named). */
export function readTrackNames(entries: Iterable<[string, unknown]>): (string | null)[] {
  const out: (string | null)[] = Array.from({ length: TRACK_COUNT }, () => null);
  for (const [key, value] of entries) {
    const t = parseTrackKey(key);
    const name = cleanTrackName(value);
    if (t !== null && name) out[t] = name;
  }
  return out;
}

// ---------- Clips ----------

const PATTERN_REF = /^[A-Za-z0-9_-]{1,40}$/;

const num = (v: unknown, lo: number, hi: number, def: number, step = 1) =>
  isFiniteNumber(v) ? clamp(Number((Math.round(v / step) * step).toFixed(step < 1 ? 1 : 0)), lo, hi) : def;

/**
 * An automation clip's points: sorted, values 0–1 to 3 decimals; at most 64. Points may lie past
 * the clip's end (up to the song's end, `room` ticks from the clip's start): shortening a clip
 * hides them rather than moving them, so lengthening it again brings the curve back (cross-check
 * finding 38). Drawing and playback cut the curve at the clip's length.
 */
function readPoints(v: unknown, room: number): AutoPoint[] | null {
  if (!Array.isArray(v)) return null;
  const points = v
    .filter((p): p is { t: number; v: number } => !!p && typeof p === "object" && isFiniteNumber((p as AutoPoint).t) && isFiniteNumber((p as AutoPoint).v))
    .map((p) => ({ t: clamp(Math.round(p.t), 0, room), v: Number(clamp(p.v, 0, 1).toFixed(3)) }))
    .sort((a, b) => a.t - b.t)
    .slice(0, MAX_AUTO_POINTS);
  return points.length ? points : null;
}

/** A pattern's colour: an index into the channel colours, or null for none. */
export function readPatternColor(v: unknown): number | null {
  return typeof v === "number" && Number.isInteger(v) && v >= 0 && v < CHANNEL_COLORS ? v : null;
}

/**
 * Clamp a stored clip for local use: a pattern clip, an audio clip (it has a `sample`) or an
 * automation clip (it has an `auto` target). Null if it can't be a clip.
 */
export function readClip(v: unknown): Clip | null {
  if (typeof v !== "object" || v === null) return null;
  const c = v as Record<string, unknown>;
  if (typeof c.auto === "string") {
    if (!parseAutoTarget(c.auto) || ![c.track, c.tick, c.len].every(isFiniteNumber)) return null;
    const tick = clamp(Math.round(c.tick as number), 0, SONG_MAX_TICKS - 1);
    const len = clamp(Math.round(c.len as number), 1, SONG_MAX_TICKS - tick);
    const points = readPoints(c.points, SONG_MAX_TICKS - tick);
    if (!points) return null;
    return {
      auto: c.auto,
      track: clamp(Math.round(c.track as number), 0, TRACK_COUNT - 1),
      tick,
      len,
      points,
      ...(c.mute === true ? { mute: true as const } : {}),
      ...author(c.by),
    };
  }
  const audio = typeof c.sample === "string";
  if (audio ? !isSampleId(c.sample) : typeof c.pattern !== "string" || !PATTERN_REF.test(c.pattern)) return null;
  if (![c.track, c.tick, c.len].every(isFiniteNumber)) return null;
  const tick = clamp(Math.round(c.tick as number), 0, SONG_MAX_TICKS - 1);
  const place = {
    track: clamp(Math.round(c.track as number), 0, TRACK_COUNT - 1),
    tick,
    len: clamp(Math.round(c.len as number), 1, SONG_MAX_TICKS - tick),
    ...(c.mute === true ? { mute: true as const } : {}),
    ...author(c.by),
  };
  if (!audio) {
    const start = isFiniteNumber(c.start) ? clamp(Math.round(c.start), 0, SONG_MAX_TICKS - 1) : 0;
    return { pattern: c.pattern as string, ...place, ...(c.once === true ? { once: true as const } : {}), ...(start ? { start } : {}) };
  }
  return {
    sample: c.sample as string,
    ...(isChannelIndex(c.channel) ? { channel: c.channel } : {}),
    ...place,
    offset: num(c.offset, 0, SAMPLE_MAX_MS, 0),
    gain: num(c.gain, CLIP_GAIN_MIN, CLIP_GAIN_MAX, 0, 0.1),
    fadeIn: num(c.fadeIn, 0, CLIP_FADE_MAX_MS, 0),
    fadeOut: num(c.fadeOut, 0, CLIP_FADE_MAX_MS, 0),
    ...(c.stretchMode === "stretch" || c.stretchMode === "resample" ? { stretchMode: c.stretchMode } : {}),
    ...(isFiniteNumber(c.fitTempo) ? { fitTempo: readBpm(c.fitTempo) } : {}),
    ...(isFiniteNumber(c.speed) && Number(clamp(c.speed, CLIP_SPEED_MIN, CLIP_SPEED_MAX).toFixed(4)) !== 1
      ? { speed: Number(clamp(c.speed, CLIP_SPEED_MIN, CLIP_SPEED_MAX).toFixed(4)) }
      : {}),
  };
}

const CLIP_KEYS = ["pattern", "track", "tick", "len", "mute", "once", "start", "by"];
const AUDIO_CLIP_KEYS = ["sample", "channel", "track", "tick", "len", "offset", "gain", "fadeIn", "fadeOut", "mute", "speed", "stretchMode", "fitTempo", "by"];
const AUTO_CLIP_KEYS = ["auto", "track", "tick", "len", "points", "mute", "by"];

/** Strict check: exactly the fields of a clip, each in range (what reading would give back). */
export function isValidClip(v: unknown): v is Clip {
  if (typeof v !== "object" || v === null) return false;
  const c = v as Record<string, unknown>;
  const keys = typeof c.auto === "string" ? AUTO_CLIP_KEYS : typeof c.sample === "string" ? AUDIO_CLIP_KEYS : CLIP_KEYS;
  if (typeof c.auto === "string" && (!Array.isArray(c.points) || c.points.some((p) => !p || typeof p !== "object" || Object.keys(p).length !== 2)))
    return false;
  if (!Object.keys(c).every((k) => keys.includes(k)) || ("mute" in c && c.mute !== true)) return false;
  const read = readClip(v);
  return read !== null && sameClip(read, c as unknown as Clip) && Object.keys(read).length === Object.keys(c).length;
}

/** Same placement and settings (clips are compared by value: the store rebuilds them). */
export const sameClip = (a: Clip, b: Clip) => {
  if (a.track !== b.track || a.tick !== b.tick || a.len !== b.len || (a.mute === true) !== (b.mute === true) || a.by !== b.by) return false;
  if (isAudioClip(a) !== isAudioClip(b) || isAutoClip(a) !== isAutoClip(b)) return false;
  if (isAutoClip(a)) {
    const o = b as typeof a;
    return a.auto === o.auto && a.points.length === o.points.length && a.points.every((p, i) => p.t === o.points[i]!.t && p.v === o.points[i]!.v);
  }
  if (!isAudioClip(a)) {
    const o = b as typeof a;
    return a.pattern === o.pattern && (a.once === true) === (o.once === true) && (a.start ?? 0) === (o.start ?? 0);
  }
  const o = b as typeof a;
  return a.sample === o.sample && a.channel === o.channel && a.offset === o.offset && a.gain === o.gain &&
    a.fadeIn === o.fadeIn && a.fadeOut === o.fadeOut && (a.speed ?? 1) === (o.speed ?? 1) &&
    a.stretchMode === o.stretchMode && a.fitTempo === o.fitTempo;
};
