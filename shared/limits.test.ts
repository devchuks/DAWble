/**
 * Project limits (cross-check finding 3): commands refuse an edit that would pass a limit and say
 * so; if a project is over a limit anyway (an older client, a merge), repair removes what matters
 * least: binned patterns before live ones, samples nothing uses before ones in use.
 */
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createCommands } from "./commands";
import { getClips, getNotes, getPattern, getPatterns, getSamples, insertPattern, readProject, seedProject } from "./doc";
import { repairDoc } from "./repair";
import { MAX_CLIPS, MAX_NOTES_PER_PATTERN, MAX_PATTERNS, MAX_SAMPLES } from "./schema";

const NOW = 1_800_000_000_000;
const P = "p1";
const hex = (i: number) => i.toString(16).padStart(64, "0");

function project() {
  const doc = new Y.Doc();
  seedProject(doc, P, NOW);
  const said: string[] = [];
  return { doc, said, commands: createCommands(doc, { now: () => NOW, onLimit: (m) => said.push(m) }) };
}

describe("project limits", () => {
  it("notes: an edit that would pass the limit is refused whole, and says why", () => {
    const { doc, said, commands } = project();
    const notes = getNotes(getPattern(doc, P)!)!;
    doc.transact(() => {
      for (let i = 0; i < MAX_NOTES_PER_PATTERN - 1; i++) notes.set(`n${i}`, { ch: 4, tick: 0, len: 240, pitch: i % 128, vel: 100 });
    });
    expect(commands.addNotes(P, [{ ch: 0, tick: 0, len: 240, pitch: 60 }, { ch: 0, tick: 240, len: 240, pitch: 60 }])).toEqual([]);
    expect(notes.size).toBe(MAX_NOTES_PER_PATTERN - 1);
    expect(said).toEqual(["A pattern holds at most 4,096 notes"]);
    expect(commands.addNote(P, { ch: 0, tick: 0, len: 240, pitch: 60 })).not.toBeNull(); // the last one fits
    expect(commands.toggleStep(P, 1, 3)).toBe(false); // full now
    expect(notes.size).toBe(MAX_NOTES_PER_PATTERN);
  });

  it("patterns, clips and samples refuse past their limits too", () => {
    const { doc, said, commands } = project();
    doc.transact(() => {
      for (let i = 1; i < MAX_PATTERNS; i++) insertPattern(doc, `p_${i}`, `Pattern ${i}`, NOW + i);
    });
    expect(commands.createPattern()).toBeNull();
    expect(commands.duplicatePattern(P)).toBeNull();
    const clips = getClips(doc);
    doc.transact(() => {
      for (let i = 0; i < MAX_CLIPS; i++) clips.set(`c${i}`, { pattern: P, track: i % 16, tick: (i >> 4) * 3840, len: 3840 });
    });
    expect(commands.addClips([{ pattern: P, track: 0, tick: 0, len: 3840 }])).toEqual([]);
    const samples = getSamples(doc);
    doc.transact(() => {
      for (let i = 0; i < MAX_SAMPLES; i++) samples.set(hex(i), { name: `s${i}`, bytes: 10, ms: 10 });
    });
    commands.addSample({ id: hex(9999), info: { name: "one more", bytes: 10, ms: 10 } });
    expect(samples.has(hex(9999))).toBe(false);
    expect(said).toEqual([
      "A project holds at most 128 patterns",
      "A project holds at most 128 patterns",
      "A song holds at most 2,048 clips",
      "A project holds at most 512 samples",
    ]);
  });

  it("over the pattern limit, repair empties the bin first, not live patterns", () => {
    const { doc } = project();
    doc.transact(() => {
      for (let i = 1; i < MAX_PATTERNS; i++) insertPattern(doc, `p_${i}`, `Pattern ${i}`, NOW + i);
      // Two old patterns in the bin, made before everything else.
      for (const id of ["p_old1", "p_old2"]) {
        const p = insertPattern(doc, id, id, NOW - 1000);
        p.set("deleted", NOW - 500);
      }
    });
    expect(getPatterns(doc).size).toBe(MAX_PATTERNS + 2);
    repairDoc(doc, NOW);
    expect(getPatterns(doc).has("p_old1")).toBe(false);
    expect(getPatterns(doc).has("p_old2")).toBe(false);
    expect(readProject(doc).patterns.filter((p) => p.deleted === null)).toHaveLength(MAX_PATTERNS);
  });

  it("over the sample limit, repair removes samples nothing uses, and keeps the clips of ones in use", () => {
    const { doc } = project();
    const samples = getSamples(doc);
    doc.transact(() => {
      for (let i = 0; i <= MAX_SAMPLES; i++) samples.set(hex(i), { name: `s${i}`, bytes: 10, ms: 10 });
      // The last two by id are in use: one by an audio clip, one by a channel.
      getClips(doc).set("c_audio", { sample: hex(MAX_SAMPLES), track: 0, tick: 0, len: 960, offset: 0, gain: 0, fadeIn: 0, fadeOut: 0 });
    });
    const used = hex(MAX_SAMPLES);
    repairDoc(doc, NOW);
    expect(samples.size).toBe(MAX_SAMPLES);
    expect(samples.has(used)).toBe(true);
    expect(getClips(doc).has("c_audio")).toBe(true);
  });
});
