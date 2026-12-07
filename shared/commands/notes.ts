/** Notes and Sequencer steps. One transaction, one undo step each (see `../commands.ts`). */
import * as Y from "yjs";
import {
  MAX_NOTES_PER_PATTERN,
  ROOT_PITCH,
  STEP_TICKS,
  stepKey,
  type ChannelIndex,
  type Note,
} from "../schema";
import {
  makeNote,
  readNote,
  sameNote,
} from "../sanitize";
import type { CommandContext } from "./context";
import { type NoteInput, type NotePatch } from "./types";

export function notesCommands(ctx: CommandContext) {
  const { newId, transact, notesOf, label, stamp, room } = ctx;
  const notesFull = `A pattern holds at most ${MAX_NOTES_PER_PATTERN.toLocaleString("en-GB")} notes`;
  /** Ids of notes on this channel that start exactly at this step. */
  const stepNotes = (notes: Y.Map<unknown>, ch: ChannelIndex, step: number) => {
    const tick = step * STEP_TICKS;
    const ids: string[] = [];
    for (const [id, value] of notes.entries()) {
      const n = readNote(value);
      if (n && n.ch === ch && n.tick === tick) ids.push(id);
    }
    return ids;
  };

  /**
   * Turning a step off deletes every note starting there. Turning it on uses the key
   * `s{ch}_{tick}` when free (two people turning the same step on get one note); if that key
   * belongs to a note that was moved away, a fresh id is used so the moved note stays put.
   * Call inside a transaction.
   */
  const writeStep = (notes: Y.Map<unknown>, ch: ChannelIndex, step: number, on: boolean) => {
    const here = stepNotes(notes, ch, step);
    if (!on) {
      here.forEach((id) => notes.delete(id));
      return;
    }
    if (here.length) return;
    if (notes.size >= MAX_NOTES_PER_PATTERN) return;
    const tick = step * STEP_TICKS;
    const key = notes.has(stepKey(ch, tick)) ? newId() : stepKey(ch, tick);
    const note = makeNote({ ch, tick, len: STEP_TICKS, pitch: ROOT_PITCH, step: true });
    if (note) notes.set(key, stamp(note));
  };

  /**
   * Writes an edited note. A step note keyed `s{ch}_{tick}` that moves off its step gets a key of
   * its own, so the step's key is free again (cross-check finding 36: an offline partner turning
   * that step off and on wrote the same key as the moved note, and one of the two notes was lost).
   * The new key is `{old}m1` (or the next free number), the same on every screen, so two people
   * moving the note at once still end up with one note, as for any other note. Returns the key
   * the note is under now. Call inside a transaction.
   */
  const writeEdited = (notes: Y.Map<unknown>, id: string, note: Note): string => {
    const step = /^s(\d+)_(\d+)$/.exec(id);
    if (!step || (Number(step[1]) === note.ch && Number(step[2]) === note.tick)) {
      notes.set(id, note);
      return id;
    }
    let n = 1;
    while (notes.has(`${id}m${n}`)) n++;
    const key = `${id}m${n}`;
    notes.delete(id);
    notes.set(key, note);
    return key;
  };

  /** Adds several notes in one transaction (one undo step), e.g. duplicating a selection. */
  const addNotes = (patternId: string, inputs: readonly NoteInput[], verb = "Add"): string[] => {
    const notes = notesOf(patternId);
    if (!notes) return [];
    const made = inputs.map(makeNote).filter((n): n is Note => n !== null).map(stamp);
    if (!made.length) return [];
    if (!room(notes.size + made.length <= MAX_NOTES_PER_PATTERN, notesFull)) return [];
    const ids = made.map(() => newId());
    transact(label(verb, "note", made.length), patternId, () =>
      made.forEach((note, i) => notes.set(ids[i]!, note)),
    );
    return ids;
  };

  return {
    /** Sequencer click on one step. Returns whether the step is on afterwards. */
    toggleStep(patternId: string, ch: ChannelIndex, step: number): boolean {
      const notes = notesOf(patternId);
      if (!notes || !Number.isInteger(step) || step < 0) return false;
      const want = stepNotes(notes, ch, step).length === 0;
      if (want && !room(notes.size < MAX_NOTES_PER_PATTERN, notesFull)) return false;
      transact(want ? "Add step" : "Clear step", patternId, () => writeStep(notes, ch, step, want));
      return want;
    },

    /**
     * Sets several steps on one channel in one transaction: a click-and-drag paint gesture is
     * one edit and one undo step. Steps already in the wanted state are left alone.
     */
    setSteps(patternId: string, ch: ChannelIndex, changes: readonly { step: number; on: boolean }[]) {
      const notes = notesOf(patternId);
      if (!notes) return;
      const todo = changes.filter(
        ({ step, on }) =>
          Number.isInteger(step) && step >= 0 && stepNotes(notes, ch, step).length > 0 !== on,
      );
      if (!todo.length) return;
      if (!room(notes.size + todo.filter((c) => c.on).length <= MAX_NOTES_PER_PATTERN, notesFull)) return;
      const verb = todo.every((c) => c.on) ? "Add" : todo.every((c) => !c.on) ? "Clear" : "Change";
      transact(label(verb, "step", todo.length), patternId, () =>
        todo.forEach(({ step, on }) => writeStep(notes, ch, step, on)),
      );
    },

    /** Returns the new note's id, or null if the pattern no longer exists. */
    addNote(patternId: string, input: NoteInput): string | null {
      return addNotes(patternId, [input])[0] ?? null;
    },

    addNotes,

    /**
     * Commits the end result of a move, resize or velocity gesture: one transaction for all
     * notes. Notes deleted meanwhile are skipped; unchanged notes are not rewritten.
     */
    /** Returns the notes whose key changed (a moved step note): old key → new key. */
    updateNotes(patternId: string, changes: readonly NotePatch[], verb = "Edit"): ReadonlyMap<string, string> {
      const moved = new Map<string, string>();
      const notes = notesOf(patternId);
      if (!notes) return moved;
      const writes: [string, Note][] = [];
      for (const { id, patch } of changes) {
        const current = readNote(notes.get(id));
        if (!current) continue;
        // Resizing a step note gives it a length of its own: an ordinary note from then on (FL).
        const { step, ...rest } = current;
        const next = makeNote({ ...(patch.len !== undefined && patch.len !== current.len ? rest : { ...rest, step }), ...patch });
        if (next && !sameNote(current, next)) writes.push([id, next]);
      }
      if (writes.length)
        transact(label(verb, "note", writes.length), patternId, () =>
          writes.forEach(([id, note]) => {
            const key = writeEdited(notes, id, note);
            if (key !== id) moved.set(id, key);
          }),
        );
      return moved;
    },

    /**
     * Cuts every listed note that spans `at` into two at that tick (FL Studio's Slice tool). Both
     * halves keep the note's pitch, velocity and mute. One transaction, one undo step.
     */
    sliceNotes(patternId: string, ids: readonly string[], at: number, isHeld: (id: string) => boolean = () => false): string[] {
      const notes = notesOf(patternId);
      if (!notes || !Number.isInteger(at)) return [];
      const cuts: [string, Note, Note][] = [];
      for (const id of ids) {
        const n = readNote(notes.get(id));
        if (!n || isHeld(id) || at <= n.tick || at >= n.tick + n.len) continue;
        const left = makeNote({ ...n, len: at - n.tick });
        const right = makeNote({ ...n, tick: at, len: n.tick + n.len - at });
        if (left && right) cuts.push([id, left, right]);
      }
      if (!cuts.length) return [];
      if (!room(notes.size + cuts.length <= MAX_NOTES_PER_PATTERN, notesFull)) return [];
      const made = cuts.map(() => newId());
      transact(label("Slice", "note", cuts.length), patternId, () =>
        cuts.forEach(([id, left, right], i) => {
          notes.set(id, left);
          notes.set(made[i]!, right);
        }),
      );
      return made;
    },

    /** Deletes notes, skipping any the partner is holding (the "being edited by" lock). */
    /**
     * A tool's result as one edit (one undo step): notes changed, removed and added (glue, chop,
     * arpeggiate, randomize). Returns the added notes' ids, or null when nothing could be done.
     */
    editNotes(
      patternId: string,
      edit: { update: readonly NotePatch[]; remove: readonly string[]; add: readonly NoteInput[] },
      verb = "Edit",
    ): { made: string[]; moved: ReadonlyMap<string, string> } | null {
      const moved = new Map<string, string>();
      const notes = notesOf(patternId);
      if (!notes) return null;
      const removed = new Set(edit.remove.filter((id) => notes.has(id)));
      const writes: [string, Note][] = [];
      for (const { id, patch } of edit.update) {
        const current = readNote(notes.get(id));
        if (!current || removed.has(id)) continue;
        const { step, ...rest } = current;
        const next = makeNote({ ...(patch.len !== undefined && patch.len !== current.len ? rest : { ...rest, step }), ...patch });
        if (next && !sameNote(current, next)) writes.push([id, next]);
      }
      const made = edit.add.map(makeNote).filter((n): n is Note => n !== null).map(stamp);
      if (!writes.length && !removed.size && !made.length) return { made: [], moved };
      if (!room(notes.size - removed.size + made.length <= MAX_NOTES_PER_PATTERN, notesFull)) return null;
      const ids = made.map(() => newId());
      const count = Math.max(writes.length + removed.size, made.length);
      transact(label(verb, "note", count), patternId, () => {
        writes.forEach(([id, note]) => {
          const key = writeEdited(notes, id, note);
          if (key !== id) moved.set(id, key);
        });
        removed.forEach((id) => notes.delete(id));
        made.forEach((note, i) => notes.set(ids[i]!, note));
      });
      return { made: ids, moved };
    },

    deleteNotes(
      patternId: string,
      ids: readonly string[],
      isHeld: (id: string) => boolean = () => false,
      verb = "Delete",
    ) {
      const notes = notesOf(patternId);
      if (!notes) return;
      const targets = ids.filter((id) => notes.has(id) && !isHeld(id));
      if (targets.length)
        transact(label(verb, "note", targets.length), patternId, () =>
          targets.forEach((id) => notes.delete(id)),
        );
    },
  };
}
