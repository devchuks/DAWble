/**
 * Pure timing maths for the scheduler (docs/06-audio-engine.md), kept free of Web Audio so it
 * can be unit-tested.
 *
 * Time is a line: absolute tick = anchor.tick + (t - anchor.time) * ticksPerSecond.
 * A tempo change starts a new line from the current position, so playback never jumps.
 * Absolute ticks count up forever while looping; loop k covers [k*L, (k+1)*L).
 */
import { PPQ, swingOffset } from "../../shared/schema";
import type { NoteEntry } from "../../shared/doc";
import type { Note } from "../../shared/schema";

export interface Anchor {
  /** Absolute tick at `time`. */
  readonly tick: number;
  /** AudioContext time in seconds. */
  readonly time: number;
  readonly bpm: number;
}

export const ticksPerSecond = (bpm: number) => (bpm / 60) * PPQ;

export const tickAt = (a: Anchor, time: number) => a.tick + (time - a.time) * ticksPerSecond(a.bpm);

export const timeAt = (a: Anchor, tick: number) => a.time + (tick - a.tick) / ticksPerSecond(a.bpm);

/** Starts a new line at `time` from wherever the old one was, optionally with a new tempo. */
export const reanchor = (a: Anchor, time: number, bpm = a.bpm): Anchor => ({
  tick: tickAt(a, time),
  time,
  bpm,
});

export interface Occurrence {
  /** Unique per note per loop pass, e.g. "s0_240@3": prevents booking the same hit twice. */
  readonly key: string;
  readonly noteId: string;
  readonly note: Note;
  readonly absTick: number;
  /** Length in ticks, cut at the pattern end. */
  readonly lenTicks: number;
}

/**
 * Every note start in the half-open window [from, to) of absolute ticks, for a pattern looping
 * every `loopTicks`. `notes` must be sorted by tick (PatternSnapshot.notes is). Notes at or past
 * the loop end are hidden (a shortened pattern keeps them) and never play; muted notes never play.
 */
export function occurrencesIn(
  notes: readonly NoteEntry[],
  loopTicks: number,
  from: number,
  to: number,
  /** Swing, 0–100 %: off-beat 16ths play later (swingOffset). */
  swing = 0,
  /** Where tick 0 is in the pattern (a loop range's start), so swing keeps falling on the same 16ths. */
  phase = 0,
): Occurrence[] {
  const out: Occurrence[] = [];
  if (!(to > from) || !(loopTicks > 0) || !notes.length) return out;
  for (let k = Math.floor(from / loopTicks); k * loopTicks < to; k++) {
    const base = k * loopTicks;
    for (const { id, note } of notes) {
      if (note.tick >= loopTicks) break;
      if (note.mute) continue;
      // Swing only delays, so a note whose unswung start is past the window ends the search.
      if (base + note.tick >= to) break;
      const abs = base + note.tick + swingOffset(note.tick + phase, swing);
      if (abs < from || abs >= to) continue;
      out.push({
        key: `${id}@${k}`,
        noteId: id,
        note,
        absTick: abs,
        lenTicks: Math.min(note.len, loopTicks - note.tick),
      });
    }
  }
  return out;
}

/** Position inside the loop for an absolute tick. */
export const loopPosition = (absTick: number, loopTicks: number) =>
  ((absTick % loopTicks) + loopTicks) % loopTicks;
