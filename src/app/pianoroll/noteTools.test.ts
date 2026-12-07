import { describe, expect, it } from "vitest";
import { arpeggiate, chop, chordPitches, flip, glue, quantize, randomize, strum, type Entry } from "./noteTools";

const n = (id: string, tick: number, len: number, pitch = 60, vel = 100): Entry => ({ id, note: { ch: 0, tick, len, pitch, vel } });
const LOOP = 3840;

describe("note tools", () => {
  it("glue joins touching and overlapping notes of one pitch; others stay", () => {
    const r = glue([n("a", 0, 240), n("b", 240, 240), n("c", 400, 400), n("d", 1000, 100), n("e", 0, 240, 62)]);
    expect(r).toEqual({ update: [{ id: "a", patch: { len: 800 } }], remove: ["b", "c"] });
  });

  it("chop cuts notes into pieces of the step; the last is shorter", () => {
    const r = chop([n("a", 0, 600), n("b", 960, 100)], 240);
    expect(r.update).toEqual([{ id: "a", patch: { len: 240 } }]);
    expect(r.add.map((x) => [x.tick, x.len, x.pitch])).toEqual([[240, 240, 60], [480, 120, 60]]);
  });

  it("quantize pulls starts by strength; ends only when asked", () => {
    expect(quantize([n("a", 100, 200)], { grid: 240, start: 1, end: 0 }, LOOP)).toEqual([{ id: "a", patch: { tick: 0, len: 200 } }]);
    expect(quantize([n("a", 100, 200)], { grid: 240, start: 0.5, end: 0 }, LOOP)).toEqual([{ id: "a", patch: { tick: 50, len: 200 } }]);
    // End 300 snaps to 240; start 100 to 0.
    expect(quantize([n("a", 100, 200)], { grid: 240, start: 1, end: 1 }, LOOP)).toEqual([{ id: "a", patch: { tick: 0, len: 240 } }]);
    expect(quantize([n("a", 0, 240)], { grid: 240, start: 1, end: 1 }, LOOP)).toEqual([]);
  });

  it("chord stamp pitches", () => {
    expect(chordPitches(60, "min7")).toEqual([60, 63, 67, 70]);
    expect(chordPitches(125, "maj")).toEqual([125]);
  });

  it("arpeggiate turns a chord into a run through its length", () => {
    const chord = [n("a", 0, 960, 60), n("b", 0, 960, 64), n("c", 0, 960, 67)];
    const up = arpeggiate(chord, { step: 240, gate: 0.5, direction: "up", octaves: 1 }, LOOP);
    expect(up.remove.sort()).toEqual(["a", "b", "c"]);
    expect(up.add.map((x) => [x.tick, x.pitch, x.len])).toEqual([[0, 60, 120], [240, 64, 120], [480, 67, 120], [720, 60, 120]]);
    const updown = arpeggiate(chord, { step: 240, gate: 1, direction: "updown", octaves: 1 }, LOOP);
    expect(updown.add.map((x) => x.pitch)).toEqual([60, 64, 67, 64]);
  });

  it("strum delays each higher note; ends stay", () => {
    const r = strum([n("a", 0, 960, 60), n("b", 0, 960, 64), n("c", 0, 960, 67)], 30, true, LOOP);
    expect(r).toEqual([{ id: "b", patch: { tick: 30, len: 930 } }, { id: "c", patch: { tick: 60, len: 900 } }]);
  });

  it("randomize stays on the grid and in the key", () => {
    let seed = 1;
    const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const notes = randomize(0, LOOP, { root: 0, scale: "major" }, { grid: 240, density: 0.6, low: 60, octaves: 1, maxCells: 2 }, { vel: 100 }, random);
    expect(notes.length).toBeGreaterThan(3);
    for (const x of notes) {
      expect(x.tick % 240).toBe(0);
      expect([0, 2, 4, 5, 7, 9, 11]).toContain(x.pitch % 12);
      expect(x.tick + x.len).toBeLessThanOrEqual(LOOP);
    }
  });

  it("flip mirrors in time within the span, or in pitch around the middle", () => {
    expect(flip([n("a", 0, 240, 60), n("b", 480, 480, 67)], "time")).toEqual([{ id: "a", patch: { tick: 720 } }, { id: "b", patch: { tick: 0 } }]);
    expect(flip([n("a", 0, 240, 60), n("b", 480, 480, 67), n("c", 0, 10, 62)], "pitch")).toEqual([
      { id: "a", patch: { pitch: 67 } },
      { id: "b", patch: { pitch: 60 } },
      { id: "c", patch: { pitch: 65 } },
    ]);
  });
});
