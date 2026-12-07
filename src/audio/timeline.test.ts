import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { loopPosition, occurrencesIn, reanchor, tickAt, timeAt, type Anchor } from "./timeline";
import type { NoteEntry } from "../../shared/doc";
import type { ChannelIndex } from "../../shared/schema";

const note = (id: string, tick: number, len = 240, ch: ChannelIndex = 0): NoteEntry => ({
  id,
  note: { ch, tick, len, pitch: 60, vel: 100 },
});
const LOOP = 3840; // one bar

describe("time line", () => {
  it("120 BPM is 1920 ticks per second", () => {
    const a: Anchor = { tick: 0, time: 1, bpm: 120 };
    expect(tickAt(a, 2)).toBe(1920);
    expect(timeAt(a, 960)).toBe(1.5);
  });

  it("a tempo change continues from the current position without a jump", () => {
    const a: Anchor = { tick: 0, time: 0, bpm: 120 };
    const b = reanchor(a, 1, 60);
    expect(b.tick).toBe(tickAt(a, 1));
    expect(tickAt(b, 1)).toBe(tickAt(a, 1));
    expect(tickAt(b, 2) - tickAt(b, 1)).toBe(960); // half speed afterwards
  });

  it("loop positions wrap, including negative ticks", () => {
    expect(loopPosition(3840 + 240, LOOP)).toBe(240);
    expect(loopPosition(-240, LOOP)).toBe(3600);
  });
});

describe("occurrencesIn", () => {
  const notes = [note("a", 0), note("b", 960), note("c", 2880)];

  it("uses half-open windows: a note on a boundary is booked exactly once", () => {
    const first = occurrencesIn(notes, LOOP, 0, 960).map((o) => o.key);
    const second = occurrencesIn(notes, LOOP, 960, 3840).map((o) => o.key);
    expect(first).toEqual(["a@0"]);
    expect(second).toEqual(["b@0", "c@0"]);
  });

  it("crosses the loop end and names each pass separately", () => {
    const keys = occurrencesIn(notes, LOOP, 2880, 3840 + 961).map((o) => o.key);
    expect(keys).toEqual(["c@0", "a@1", "b@1"]);
  });

  it("never plays notes past the end of a shortened pattern, and cuts long notes at the end", () => {
    const long = [note("x", 0, 9999), note("hidden", 4000)];
    const occ = occurrencesIn(long, LOOP, 0, LOOP);
    expect(occ.map((o) => o.noteId)).toEqual(["x"]);
    expect(occ[0]!.lenTicks).toBe(LOOP);
  });

  it("splitting a span into any windows books every note exactly once", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.integer({ min: 0, max: LOOP - 1 }), { maxLength: 24 }),
        fc.array(fc.double({ min: 0.5, max: 900, noNaN: true }), { minLength: 1, maxLength: 60, size: "max" }),
        (ticks, steps) => {
          const sorted = [...ticks].sort((a, b) => a - b).map((t, i) => note(`n${i}`, t));
          const end = LOOP * 3;
          const seen: string[] = [];
          let from = 0;
          for (const step of [...steps, end]) {
            const to = Math.min(end, from + step);
            seen.push(...occurrencesIn(sorted, LOOP, from, to).map((o) => o.key));
            from = to;
            if (from >= end) break;
          }
          if (from < end) seen.push(...occurrencesIn(sorted, LOOP, from, end).map((o) => o.key));
          expect(new Set(seen).size).toBe(seen.length);
          expect(seen.length).toBe(sorted.length * 3);
        },
      ),
      { numRuns: 300 },
    );
  });
});

describe("swing (played later, the notes don't move)", () => {
  const n = (tick: number) => ({ id: `n${tick}`, note: { ch: 0, tick, len: 120, pitch: 60, vel: 100 } });
  const notes = [n(0), n(240), n(300), n(480), n(720)];

  it("only notes exactly on an off-beat 16th move: up to a third of a step at 100 %", () => {
    const at = (swing: number) => occurrencesIn(notes, 3840, 0, 3840, swing).map((o) => o.absTick);
    expect(at(0)).toEqual([0, 240, 300, 480, 720]);
    expect(at(100)).toEqual([0, 320, 300, 480, 800]);
    expect(at(50)).toEqual([0, 280, 300, 480, 760]);
  });

  it("a note swung past the window's end doesn't hide a later note inside it", () => {
    // 240 swung to 320 is past [290, 310); the note at 300, later in the list, is inside.
    expect(occurrencesIn(notes, 3840, 290, 310, 100).map((o) => o.noteId)).toEqual(["n300"]);
    // And a swung note is found in a window after its unswung time.
    expect(occurrencesIn(notes, 3840, 310, 330, 100).map((o) => o.noteId)).toEqual(["n240"]);
  });
});
