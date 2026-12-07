/**
 * The Piano Roll's note tools, as FL Studio's (docs/09-ui-design.md): glue, chop, quantize, chord
 * stamp, arpeggiate, strum, randomize and flip. Pure functions from notes to changes; the Piano
 * Roll commits each result as one edit.
 */
import { PITCH_MAX, SCALES, type Note, type ProjectKey } from "../../../shared/schema";

export interface Entry {
  readonly id: string;
  readonly note: Note;
}
export type Patch = { id: string; patch: Partial<Pick<Note, "tick" | "len" | "pitch" | "vel">> };
/** A new note: everything but its channel (the Piano Roll's). */
export type NewNote = Omit<Note, "ch" | "by">;

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** What a note made from `n` keeps: everything but its channel, author and step mark. */
function carry(n: Note): NewNote {
  const out: Record<string, unknown> = { ...n };
  delete out.ch;
  delete out.by;
  delete out.step;
  return out as unknown as NewNote;
}

/**
 * Glue (FL's Ctrl+G): notes of the same pitch that touch or overlap become one note, from the first
 * start to the last end. The first keeps its id and properties; the others are removed.
 */
export function glue(notes: readonly Entry[]): { update: Patch[]; remove: string[] } {
  const update: Patch[] = [];
  const remove: string[] = [];
  const byPitch = new Map<number, Entry[]>();
  for (const e of notes) byPitch.set(e.note.pitch, [...(byPitch.get(e.note.pitch) ?? []), e]);
  for (const list of byPitch.values()) {
    list.sort((a, b) => a.note.tick - b.note.tick);
    let head: Entry | null = null;
    let end = 0;
    const close = () => {
      if (head && end !== head.note.tick + head.note.len) update.push({ id: head.id, patch: { len: end - head.note.tick } });
    };
    for (const e of list) {
      if (head && e.note.tick <= end) {
        end = Math.max(end, e.note.tick + e.note.len);
        remove.push(e.id);
        continue;
      }
      close();
      head = e;
      end = e.note.tick + e.note.len;
    }
    close();
  }
  return { update, remove };
}

/**
 * Chop (FL's Ctrl+U): each note longer than `step` is cut into pieces `step` long (the last one
 * shorter). The first piece keeps the note's id.
 */
export function chop(notes: readonly Entry[], step: number): { update: Patch[]; add: NewNote[] } {
  const update: Patch[] = [];
  const add: NewNote[] = [];
  if (!(step >= 1)) return { update, add };
  for (const { id, note } of notes) {
    if (note.len <= step) continue;
    update.push({ id, patch: { len: step } });
    const rest = carry(note);
    for (let t = note.tick + step; t < note.tick + note.len && add.length < 4096; t += step)
      add.push({ ...rest, tick: t, len: Math.min(step, note.tick + note.len - t) });
  }
  return { update, add };
}

export interface QuantizeOptions {
  /** The grid, in ticks. */
  readonly grid: number;
  /** How far starts move toward the grid, 0–1 (1: all the way). */
  readonly start: number;
  /** How far ends move toward the grid, 0–1 (0: lengths kept). */
  readonly end: number;
}

/** Quantize (FL's Quantize tool): starts and ends pulled toward the grid by the given strengths. */
export function quantize(notes: readonly Entry[], o: QuantizeOptions, loopTicks: number): Patch[] {
  if (!(o.grid >= 1)) return [];
  const toGrid = (t: number) => Math.round(t / o.grid) * o.grid;
  return notes.flatMap(({ id, note }) => {
    const tick = clamp(Math.round(note.tick + (toGrid(note.tick) - note.tick) * o.start), 0, loopTicks - 1);
    const endRaw = note.tick + note.len;
    let end = Math.round(endRaw + (toGrid(endRaw) - endRaw) * o.end);
    if (o.end === 0) end = tick + note.len;
    if (end <= tick) end = tick + (o.end > 0 ? o.grid : note.len);
    const len = Math.max(1, Math.min(end, loopTicks) - tick);
    return tick !== note.tick || len !== note.len ? [{ id, patch: { tick, len } }] : [];
  });
}

/** FL's Chord Stamp chords: semitones above the clicked note. */
export const CHORDS: readonly { id: string; name: string; steps: readonly number[] }[] = [
  { id: "maj", name: "Major", steps: [0, 4, 7] },
  { id: "min", name: "Minor", steps: [0, 3, 7] },
  { id: "dim", name: "Diminished", steps: [0, 3, 6] },
  { id: "aug", name: "Augmented", steps: [0, 4, 8] },
  { id: "sus2", name: "Sus2", steps: [0, 2, 7] },
  { id: "sus4", name: "Sus4", steps: [0, 5, 7] },
  { id: "maj7", name: "Major 7th", steps: [0, 4, 7, 11] },
  { id: "min7", name: "Minor 7th", steps: [0, 3, 7, 10] },
  { id: "dom7", name: "Dominant 7th", steps: [0, 4, 7, 10] },
  { id: "min9", name: "Minor 9th", steps: [0, 3, 7, 10, 14] },
  { id: "maj9", name: "Major 9th", steps: [0, 4, 7, 11, 14] },
  { id: "add9", name: "Add 9", steps: [0, 4, 7, 14] },
  { id: "6", name: "Major 6th", steps: [0, 4, 7, 9] },
  { id: "m6", name: "Minor 6th", steps: [0, 3, 7, 9] },
  { id: "5", name: "Power", steps: [0, 7, 12] },
  { id: "oct", name: "Octave", steps: [0, 12] },
];

/** The pitches of a chord stamped on `root` (those past the top of the keyboard are left out). */
export const chordPitches = (root: number, chord: string) =>
  (CHORDS.find((c) => c.id === chord)?.steps ?? [0]).map((s) => root + s).filter((p) => p >= 0 && p <= PITCH_MAX);

export type ArpDirection = "up" | "down" | "updown" | "random";
export interface ArpOptions {
  /** Time between arpeggio notes, in ticks. */
  readonly step: number;
  /** Each note's length as a share of the step, 0.1–1. */
  readonly gate: number;
  readonly direction: ArpDirection;
  /** Octaves the pattern climbs through, 1–3. */
  readonly octaves: number;
}

/**
 * Arpeggiate (FL's Arpeggiator tool): notes that start together (a chord) become a run of single
 * notes through the chord's length. Returns the notes to remove and the notes to add.
 */
export function arpeggiate(notes: readonly Entry[], o: ArpOptions, loopTicks: number, random: () => number = Math.random): { remove: string[]; add: NewNote[] } {
  const chords = new Map<number, Entry[]>();
  for (const e of notes) chords.set(e.note.tick, [...(chords.get(e.note.tick) ?? []), e]);
  const remove: string[] = [];
  const add: NewNote[] = [];
  const step = Math.max(1, Math.round(o.step));
  for (const [tick, chord] of chords) {
    const pitches = [...new Set(chord.map((e) => e.note.pitch))].sort((a, b) => a - b);
    const run: number[] = [];
    for (let oct = 0; oct < clamp(Math.round(o.octaves), 1, 3); oct++) for (const p of pitches) if (p + 12 * oct <= PITCH_MAX) run.push(p + 12 * oct);
    const order = o.direction === "down" ? [...run].reverse() : o.direction === "updown" && run.length > 2 ? [...run, ...run.slice(1, -1).reverse()] : run;
    const end = Math.min(loopTicks, Math.max(...chord.map((e) => e.note.tick + e.note.len)));
    const base = chord[0]!.note;
    const rest = carry(base);
    let i = 0;
    for (let t = tick; t < end && add.length < 4096; t += step, i++) {
      const pitch = o.direction === "random" ? run[Math.floor(random() * run.length)]! : order[i % order.length]!;
      add.push({ ...rest, tick: t, pitch, len: Math.max(1, Math.min(Math.round(step * clamp(o.gate, 0.1, 1)), end - t)) });
    }
    remove.push(...chord.map((e) => e.id));
  }
  return { remove, add };
}

/**
 * Strum (FL's Strumizer): within each chord (notes that start together), each higher note starts
 * `time` ticks after the one below it (`up`: from the bottom; otherwise from the top). Ends stay.
 */
export function strum(notes: readonly Entry[], time: number, up: boolean, loopTicks: number): Patch[] {
  const chords = new Map<number, Entry[]>();
  for (const e of notes) chords.set(e.note.tick, [...(chords.get(e.note.tick) ?? []), e]);
  const out: Patch[] = [];
  for (const chord of chords.values()) {
    if (chord.length < 2) continue;
    const order = [...chord].sort((a, b) => (up ? a.note.pitch - b.note.pitch : b.note.pitch - a.note.pitch));
    order.forEach(({ id, note }, i) => {
      const end = note.tick + note.len;
      const tick = clamp(note.tick + Math.round(i * time), 0, Math.min(loopTicks - 1, end - 1));
      if (tick !== note.tick) out.push({ id, patch: { tick, len: end - tick } });
    });
  }
  return out;
}

export interface RandomOptions {
  /** Grid for starts and lengths, ticks. */
  readonly grid: number;
  /** Share of grid cells that get a note, 0–1. */
  readonly density: number;
  /** Lowest pitch and how many octaves up. */
  readonly low: number;
  readonly octaves: number;
  /** Longest note, in grid cells. */
  readonly maxCells: number;
}

/**
 * Randomize (FL's Randomizer): new notes on the grid in the project's scale (every key when there
 * is none), from `from` to `to`.
 */
export function randomize(from: number, to: number, key: ProjectKey | null, o: RandomOptions, template: Omit<NewNote, "tick" | "len" | "pitch">, random: () => number = Math.random): NewNote[] {
  const grid = Math.max(1, Math.round(o.grid));
  const scale = key ? SCALES.find((s) => s.id === key.scale) : undefined;
  const allowed: number[] = [];
  for (let p = o.low; p < o.low + 12 * clamp(Math.round(o.octaves), 1, 4) && p <= PITCH_MAX; p++)
    if (!scale || !key || (scale.steps as readonly number[]).includes((((p - key.root) % 12) + 12) % 12)) allowed.push(p);
  if (!allowed.length) return [];
  const out: NewNote[] = [];
  for (let t = from; t < to && out.length < 1024; ) {
    if (random() < clamp(o.density, 0, 1)) {
      const cells = 1 + Math.floor(random() * Math.max(1, o.maxCells));
      const len = Math.min(cells * grid, to - t);
      out.push({ ...template, tick: t, len, pitch: allowed[Math.floor(random() * allowed.length)]! });
      t += len;
    } else t += grid;
  }
  return out;
}

/** Flip (FL's Flip tool): horizontally mirrors notes in time within their span; vertically mirrors pitches around the middle of their range. */
export function flip(notes: readonly Entry[], axis: "time" | "pitch"): Patch[] {
  if (notes.length < 1) return [];
  if (axis === "pitch") {
    const lo = Math.min(...notes.map((e) => e.note.pitch));
    const hi = Math.max(...notes.map((e) => e.note.pitch));
    return notes.flatMap(({ id, note }) => (lo + hi - note.pitch !== note.pitch ? [{ id, patch: { pitch: lo + hi - note.pitch } }] : []));
  }
  const start = Math.min(...notes.map((e) => e.note.tick));
  const end = Math.max(...notes.map((e) => e.note.tick + e.note.len));
  return notes.flatMap(({ id, note }) => {
    const tick = start + end - (note.tick + note.len);
    return tick !== note.tick ? [{ id, patch: { tick } }] : [];
  });
}
