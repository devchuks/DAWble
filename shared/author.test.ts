/**
 * Who added what (owner, 28 Nov 2026: "Yes, before M2"): every note, clip and sample records the
 * DAWble id of the person who added it, once, when it is created. Edits keep it; pasting or
 * duplicating credits the person pasting (owner, 28 Nov 2026). Recording only: no split sheet yet.
 */
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createCommands } from "./commands";
import { getNotes, getPattern, readProject, seedProject } from "./doc";
import { repairDoc } from "./repair";
import { isValidClip, isValidNote, readClip, readNote } from "./sanitize";
import { isValidSampleInfo, readSampleInfo } from "./model/samples";

const NOW = 1_800_000_000_000;
const P = "p1";
const SAMPLE = "a".repeat(64);

function twoPeople() {
  const doc = new Y.Doc();
  seedProject(doc, P, NOW);
  const now = () => NOW;
  return {
    doc,
    ada: createCommands(doc, { now, author: () => "u_ada" }),
    ben: createCommands(doc, { now, author: () => "u_ben" }),
    nobody: createCommands(doc, { now }),
  };
}
const notes = (doc: Y.Doc, patternId = P) => readProject(doc).patterns.find((p) => p.id === patternId)!.notes;
const note = (doc: Y.Doc, id: string) => notes(doc).find((n) => n.id === id)!.note;
const clip = (doc: Y.Doc, id: string) => readProject(doc).clips.find((c) => c.id === id)!.clip;

describe("who added what", () => {
  it("a note records who added it; edits and slices by someone else keep it", () => {
    const { doc, ada, ben } = twoPeople();
    const id = ada.addNote(P, { ch: 0, tick: 0, len: 960, pitch: 60 })!;
    expect(note(doc, id).by).toBe("u_ada");
    ben.updateNotes(P, [{ id, patch: { pitch: 64, vel: 80 } }]);
    expect(note(doc, id)).toMatchObject({ pitch: 64, vel: 80, by: "u_ada" });
    const [right] = ben.sliceNotes(P, [id], 480);
    expect(note(doc, id).by).toBe("u_ada");
    expect(note(doc, right!).by).toBe("u_ada"); // both halves are still Ada's note
  });

  it("pasting or duplicating credits the person pasting, even when the copy carries the original's author", () => {
    const { doc, ada, ben } = twoPeople();
    const id = ada.addNote(P, { ch: 0, tick: 0, len: 240, pitch: 60 })!;
    const [pasted] = ben.addNotes(P, [{ ...note(doc, id), tick: 960 }], "Paste");
    expect(note(doc, pasted!).by).toBe("u_ben");
    const copy = ben.duplicatePattern(P)!;
    expect(notes(doc, copy).map((n) => n.note.by)).toEqual(["u_ben", "u_ben"]);
  });

  it("steps, clips, automation clips, samples and imported MIDI record who added them", () => {
    const { doc, ada, ben } = twoPeople();
    ada.setSteps(P, 1, [{ step: 0, on: true }]);
    expect(notes(doc).find((n) => n.note.ch === 1)!.note.by).toBe("u_ada");
    const [c] = ben.addClips([{ pattern: P, track: 0, tick: 0, len: 3840 }]);
    expect(clip(doc, c!).by).toBe("u_ben");
    ada.updateClips([{ id: c!, patch: { tick: 3840, mute: true } }]);
    expect(clip(doc, c!)).toMatchObject({ tick: 3840, mute: true, by: "u_ben" });
    const [dup] = ada.addClips([clip(doc, c!)], "Duplicate");
    expect(clip(doc, dup!).by).toBe("u_ada");
    const auto = ada.addAutomationClip("ch:0:vol", 0.5, 3840)!;
    expect(clip(doc, auto).by).toBe("u_ada");
    ben.addSample({ id: SAMPLE, info: { name: "Pad", bytes: 1000, ms: 500 } });
    expect(readProject(doc).samples.find((s) => s.id === SAMPLE)!.info.by).toBe("u_ben");
    // A second person adding the same file doesn't take the credit.
    ada.addSample({ id: SAMPLE, info: { name: "Pad", bytes: 1000, ms: 500 } });
    expect(readProject(doc).samples.find((s) => s.id === SAMPLE)!.info.by).toBe("u_ben");
    ada.importTracks(P, [{ name: "Lead", notes: [{ tick: 0, len: 240, pitch: 72 }] }]);
    expect(notes(doc).find((n) => n.note.pitch === 72)!.note.by).toBe("u_ada");
  });

  it("an audio clip cut in two keeps its author on both parts", () => {
    const { doc, ada, ben } = twoPeople();
    ada.addSample({ id: SAMPLE, info: { name: "Pad", bytes: 1000, ms: 2000 } });
    const [c] = ada.addClips([{ sample: SAMPLE, track: 0, tick: 0, len: 3840, offset: 0, gain: 0, fadeIn: 0, fadeOut: 0 }]);
    const right = ben.cutClip(c!, 1920, 0.5)!;
    expect([clip(doc, c!).by, clip(doc, right).by]).toEqual(["u_ada", "u_ada"]);
  });

  it("with no identity nothing is recorded, and older items stay without an author", () => {
    const { doc, nobody, ben } = twoPeople();
    const id = nobody.addNote(P, { ch: 0, tick: 0, len: 240, pitch: 60 })!;
    expect(note(doc, id)).not.toHaveProperty("by");
    ben.updateNotes(P, [{ id, patch: { pitch: 62 } }]);
    expect(note(doc, id)).not.toHaveProperty("by"); // an edit doesn't claim it
  });

  it("the sanitiser keeps a valid author and drops a bad one; repair clears it and keeps the item", () => {
    const base = { ch: 0, tick: 0, len: 240, pitch: 60, vel: 100 };
    expect(readNote({ ...base, by: "u_ada" })).toEqual({ ...base, by: "u_ada" });
    expect(readNote({ ...base, by: "Ada Lovelace <ada@x>" })).toEqual(base);
    expect(isValidNote({ ...base, by: "u_ada" })).toBe(true);
    expect(isValidNote({ ...base, by: 7 })).toBe(false);
    expect(isValidNote({ ...base, mute: true, by: "u_ada" })).toBe(true);
    const c = { pattern: P, track: 0, tick: 0, len: 3840 };
    expect(isValidClip({ ...c, by: "u_ben" })).toBe(true);
    expect(isValidClip({ ...c, by: "" })).toBe(false);
    expect(readClip({ ...c, by: "../x" })).toEqual(c);
    const info = { name: "Pad", bytes: 10, ms: 10 };
    expect(isValidSampleInfo({ ...info, by: "u_ben" })).toBe(true);
    expect(isValidSampleInfo({ ...info, by: "no spaces allowed" })).toBe(false);
    expect(readSampleInfo({ ...info, by: "no spaces allowed" })).toEqual(info);

    const { doc } = twoPeople();
    getNotes(getPattern(doc, P)!)!.set("n1", { ...base, by: { name: "Ada" } });
    repairDoc(doc, NOW);
    expect(note(doc, "n1")).toEqual(base);
    expect(getNotes(getPattern(doc, P)!)!.get("n1")).toEqual(base);
  });
});
