/**
 * Step notes (FL Studio): notes made in the Sequencer are marked `step`, so the Piano Roll draws
 * them as short tabs. Moving keeps the mark; resizing makes an ordinary note.
 */
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createCommands } from "./commands";
import { readProject, seedProject } from "./doc";
import { isValidNote, readNote } from "./sanitize";

const P = "p1";
function project() {
  const doc = new Y.Doc();
  seedProject(doc, P, 1_800_000_000_000);
  return { doc, commands: createCommands(doc, { now: () => 1_800_000_000_000 }) };
}
const notes = (doc: Y.Doc) => readProject(doc).patterns.find((p) => p.id === P)!.notes;

describe("step notes", () => {
  it("the Sequencer makes step notes; the Piano Roll makes ordinary ones", () => {
    const { doc, commands } = project();
    commands.setSteps(P, 0, [{ step: 2, on: true }]);
    commands.toggleStep(P, 1, 0);
    commands.addNote(P, { ch: 4, tick: 0, len: 240, pitch: 60 });
    expect(notes(doc).map((n) => n.note.step ?? false)).toEqual(expect.arrayContaining([true, true, false]));
    expect(notes(doc).filter((n) => n.note.step)).toHaveLength(2);
  });

  it("moving keeps the mark; changing the length makes it an ordinary note", () => {
    const { doc, commands } = project();
    commands.setSteps(P, 0, [{ step: 0, on: true }]);
    const first = notes(doc)[0]!.id;
    // Moved off its step, the note gets a key of its own (finding 36); updateNotes says which.
    const id = commands.updateNotes(P, [{ id: first, patch: { tick: 480, pitch: 62, vel: 90 } }]).get(first)!;
    expect(id).toBe(`${first}m1`);
    expect(notes(doc)[0]!.note).toMatchObject({ tick: 480, pitch: 62, vel: 90, step: true });
    commands.updateNotes(P, [{ id, patch: { len: 240 } }]); // the same length: still a step
    expect(notes(doc)[0]!.note.step).toBe(true);
    commands.updateNotes(P, [{ id, patch: { len: 960 } }]);
    expect(notes(doc)[0]!.note).not.toHaveProperty("step");
  });

  it("the sanitiser keeps `step: true` only", () => {
    const base = { ch: 0, tick: 0, len: 240, pitch: 60, vel: 100 };
    expect(readNote({ ...base, step: true })).toEqual({ ...base, step: true });
    expect(readNote({ ...base, step: "yes" })).toEqual(base);
    expect(isValidNote({ ...base, step: true })).toBe(true);
    expect(isValidNote({ ...base, step: false })).toBe(false);
  });
});
