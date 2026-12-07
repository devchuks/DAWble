/**
 * What the engine plays: one pattern repeating, or the whole Arrangement (the song) repeating.
 * Both become a sorted list of notes plus a loop length, so the scheduler has one code path.
 * Pure functions, unit-tested in program.test.ts.
 */
import { BAR_TICKS, STEP_TICKS, audioStretchMode, isAudioClip, type Note, isAutoClip, type AudioStretchMode, type AutoPoint, type ChannelIndex } from "../../shared/schema";
import type { ClipEntry, NoteEntry, PatternSnapshot } from "../../shared/doc";
import { compareNoteEntries } from "../../shared/doc";

export interface Program {
  readonly kind: "pattern" | "song";
  /** The pattern id, or "song". Changing it means "something else is playing now". */
  readonly id: string;
  /** Sorted by tick (see compareNoteEntries). In a song, ticks count from the song start. */
  readonly notes: readonly NoteEntry[];
  /** Audio clips (song only), sorted by tick. */
  readonly audio: readonly AudioEvent[];
  /** Swing, 0–100 % (see swingOffset). */
  readonly swing: number;
  /** Automation clips (song only), sorted by tick: later ones win where they overlap. */
  readonly automation: readonly AutoEvent[];
  readonly loopTicks: number;
  /**
   * A loop range (FL's time selection on the ruler): where the program's tick 0 is in the pattern
   * or song. Positions shown to the user and seeks are this much later than the engine's own.
   */
  readonly start?: number;
}

/** An audio clip as the engine plays it. */
export interface AudioEvent {
  /** The clip's id: one voice per clip per pass. */
  readonly id: string;
  readonly sample: string;
  readonly channel?: ChannelIndex;
  readonly tick: number;
  readonly len: number;
  /** Seconds into the file where the clip starts. */
  readonly offset: number;
  /** Linear gain. */
  readonly gain: number;
  /** Seconds. */
  readonly fadeIn: number;
  readonly fadeOut: number;
  /** Playback rate (stretching); 1 = as recorded. */
  readonly speed: number;
  readonly stretchMode: AudioStretchMode;
  readonly fitTempo?: number;
  /** Ticks of the clip cut off before a loop range's start: playback joins the clip this far in. */
  readonly skip?: number;
}

const NO_AUDIO: readonly AudioEvent[] = [];

/** An automation clip as the engine plays it. */
export interface AutoEvent {
  readonly id: string;
  readonly target: string;
  readonly tick: number;
  readonly len: number;
  /** Ticks from the clip's start, values 0–1. */
  readonly points: readonly AutoPoint[];
}
const NO_AUTOMATION: readonly AutoEvent[] = [];

/** Same sound: the engine re-books a sounding clip only when one of these changed. */
export const sameAudioEvent = (a: AudioEvent, b: AudioEvent) =>
  a.sample === b.sample && a.channel === b.channel && a.tick === b.tick && a.len === b.len && a.offset === b.offset &&
  a.gain === b.gain && a.fadeIn === b.fadeIn && a.fadeOut === b.fadeOut && a.speed === b.speed &&
  a.stretchMode === b.stretchMode && a.fitTempo === b.fitTempo;

export const SONG_ID = "song";

const windows = new WeakMap<Program, Map<string, Program>>();

/**
 * The part of a program inside a loop range [start, end): what plays, over and over, while a time
 * selection is set on the ruler (FL Studio). Notes starting inside it play (cut at its end); audio
 * and automation clips crossing its start join part-way in. The same program and range always
 * give the same object, so the engine sees no change while nothing changes.
 */
export function windowProgram(program: Program, start: number, end: number): Program {
  const from = Math.max(0, Math.min(program.loopTicks - 1, Math.round(start)));
  const to = Math.max(from + 1, Math.min(program.loopTicks, Math.round(end)));
  if (from === 0 && to === program.loopTicks) return program;
  const key = `${from}:${to}`;
  let byRange = windows.get(program);
  if (!byRange) windows.set(program, (byRange = new Map()));
  const cached = byRange.get(key);
  if (cached) return cached;
  const notes: NoteEntry[] = [];
  for (const { id, note } of program.notes)
    if (note.tick >= from && note.tick < to) notes.push({ id, note: { ...note, tick: note.tick - from, len: Math.min(note.len, to - note.tick) } });
  const audio = program.audio.flatMap((ev): AudioEvent[] => {
    const s = Math.max(ev.tick, from);
    const e = Math.min(ev.tick + ev.len, to);
    if (e <= s) return [];
    return [{ ...ev, tick: s - from, len: e - s, skip: (ev.skip ?? 0) + (s - ev.tick) }];
  });
  const automation = program.automation.flatMap((ev): AutoEvent[] => {
    const s = Math.max(ev.tick, from);
    const e = Math.min(ev.tick + ev.len, to);
    if (e <= s) return [];
    const shift = s - ev.tick;
    return [{ ...ev, tick: s - from, len: e - s, points: shift ? ev.points.map((p) => ({ t: p.t - shift, v: p.v })) : ev.points }];
  });
  const windowed: Program = { ...program, notes, audio, automation, loopTicks: to - from, start: (program.start ?? 0) + from };
  byRange.set(key, windowed);
  return windowed;
}

const patternPrograms = new WeakMap<PatternSnapshot, Map<number, Program>>();

/** A pattern as a program. The same snapshot and swing always give the same object. */
export function patternProgram(p: PatternSnapshot, swing = 0): Program {
  let bySwing = patternPrograms.get(p);
  if (!bySwing) patternPrograms.set(p, (bySwing = new Map()));
  let program = bySwing.get(swing);
  if (!program) {
    program = { kind: "pattern", id: p.id, notes: p.notes, audio: NO_AUDIO, automation: NO_AUTOMATION, swing, loopTicks: p.lengthSteps * STEP_TICKS };
    bySwing.set(swing, program);
  }
  return program;
}

/**
 * The song: every clip's notes at their place in the Arrangement, and its audio clips. A clip
 * longer than its pattern repeats it; notes are cut at the clip's end and at the pattern's end.
 * Clips of binned patterns, muted clips and clips on muted tracks are silent. The song ends on the bar after the last clip
 * (at least one bar), then starts again.
 */
export function songProgram(
  clips: readonly ClipEntry[],
  patterns: readonly PatternSnapshot[],
  mutedTracks: ReadonlySet<number> = new Set(),
  swing = 0,
): Program {
  const byId = new Map(patterns.map((p) => [p.id, p]));
  const notes: NoteEntry[] = [];
  const audio: AudioEvent[] = [];
  const automation: AutoEvent[] = [];
  let end = 0;
  for (const { id: clipId, clip } of clips) {
    end = Math.max(end, clip.tick + clip.len);
    if (clip.mute || mutedTracks.has(clip.track)) continue;
    if (isAudioClip(clip)) {
      audio.push({
        id: clipId,
        sample: clip.sample,
        ...(clip.channel !== undefined ? { channel: clip.channel } : {}),
        tick: clip.tick,
        len: clip.len,
        offset: clip.offset / 1000,
        gain: 10 ** (clip.gain / 20),
        fadeIn: clip.fadeIn / 1000,
        fadeOut: clip.fadeOut / 1000,
        speed: clip.speed ?? 1,
        stretchMode: audioStretchMode(clip),
        ...(clip.fitTempo === undefined ? {} : { fitTempo: clip.fitTempo }),
      });
      continue;
    }
    if (isAutoClip(clip)) {
      automation.push({ id: clipId, target: clip.auto, tick: clip.tick, len: clip.len, points: clip.points });
      continue;
    }
    const pattern = byId.get(clip.pattern);
    if (!pattern || pattern.deleted !== null) continue;
    const patLen = pattern.lengthSteps * STEP_TICKS;
    const clipEnd = clip.tick + clip.len;
    // A clip that starts part-way into its pattern (cut or trimmed): notes before its start don't play.
    const start = clip.start ?? 0;
    const once = clip.once === true;
    for (let rep = Math.floor(start / patLen); rep * patLen - start < clip.len && (!once || rep === 0); rep++) {
      const base = clip.tick - start + rep * patLen;
      for (const { id, note } of pattern.notes) {
        if (note.tick >= patLen || note.mute) continue;
        const tick = base + note.tick;
        if (tick < clip.tick) continue;
        if (tick >= clipEnd) break;
        const len = Math.min(note.len, patLen - note.tick, clipEnd - tick);
        const placed: Note = { ...note, tick, len };
        notes.push({ id: `${clipId}/${id}#${rep}`, note: placed });
      }
    }
  }
  notes.sort(compareNoteEntries);
  return {
    kind: "song",
    id: SONG_ID,
    notes,
    audio,
    automation,
    swing,
    loopTicks: Math.max(BAR_TICKS, Math.ceil(end / BAR_TICKS) * BAR_TICKS),
  };
}
