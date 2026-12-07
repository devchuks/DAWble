import { describe, expect, it } from "vitest";
import { patternProgram, songProgram, windowProgram, type Program } from "./program";
import { occurrencesIn } from "./timeline";
import type { ClipEntry, PatternSnapshot } from "../../shared/doc";
import { BAR_TICKS, STEP_TICKS } from "../../shared/schema";

const pattern = (id: string, notes: [number, number][], lengthSteps: 16 | 32 | 64 = 16, deleted: number | null = null): PatternSnapshot => ({
  id,
  name: id,
  lengthSteps,
  created: 0,
  deleted,
  color: null,
  notes: notes.map(([tick, len], i) => ({ id: `${id}n${i}`, note: { ch: 0, tick, len, pitch: 60, vel: 100 } })),
});
const clip = (id: string, p: string, tick: number, len: number, track = 0): ClipEntry => ({ id, clip: { pattern: p, track, tick, len } });

describe("pattern program", () => {
  it("is the same object for the same snapshot", () => {
    const p = pattern("a", [[0, 240]]);
    expect(patternProgram(p)).toBe(patternProgram(p));
    expect(patternProgram(p).loopTicks).toBe(16 * STEP_TICKS);
  });
});

describe("song program", () => {
  const a = pattern("a", [
    [0, 240],
    [1920, 2400], // runs past the bar end: cut at the pattern end
  ]);

  it("places notes at the clip's position, repeating the pattern and cutting at the clip end", () => {
    const song = songProgram([clip("c1", "a", BAR_TICKS, BAR_TICKS * 2.5)], [a]);
    expect(song.kind).toBe("song");
    expect(song.notes.map((n) => [n.note.tick, n.note.len])).toEqual([
      [3840, 240],
      [5760, 1920],
      [7680, 240],
      [9600, 1920],
      [11520, 240], // third pass: the clip ends at 13440, where the next note would start
    ]);
    expect(song.loopTicks).toBe(4 * BAR_TICKS); // ends in bar 4 → 4 bars
    expect(new Set(song.notes.map((n) => n.id)).size).toBe(song.notes.length);
  });

  it("cuts a note at the clip's end", () => {
    const song = songProgram([clip("c1", "a", 0, 2400)], [a]);
    expect(song.notes.map((n) => [n.note.tick, n.note.len])).toEqual([
      [0, 240],
      [1920, 480],
    ]);
  });

  it("binned patterns, muted tracks and muted notes are silent but still count for the length", () => {
    const binned = pattern("b", [[0, 240]], 16, 123);
    const m = { ...a, notes: [...a.notes, { id: "m", note: { ch: 0 as const, tick: 960, len: 240, pitch: 60, vel: 100, mute: true as const } }] };
    const song = songProgram(
      [clip("c1", "b", 0, BAR_TICKS), clip("c2", "a", BAR_TICKS, BAR_TICKS, 3), clip("c3", "a", 2 * BAR_TICKS, BAR_TICKS, 1)],
      [binned, m],
      new Set([3]),
    );
    expect(song.notes.map((n) => n.note.tick)).toEqual([2 * BAR_TICKS, 2 * BAR_TICKS + 1920]);
    expect(song.loopTicks).toBe(3 * BAR_TICKS);
  });

  it("is at least one bar long, and the scheduler plays it like a pattern", () => {
    expect(songProgram([], []).loopTicks).toBe(BAR_TICKS);
    const song = songProgram([clip("c1", "a", 0, BAR_TICKS), clip("c2", "a", BAR_TICKS, BAR_TICKS, 1)], [a]);
    const occ = occurrencesIn(song.notes, song.loopTicks, 0, song.loopTicks * 2);
    expect(occ.map((o) => o.absTick)).toEqual([0, 1920, 3840, 5760, 7680, 9600, 11520, 13440]);
  });
});

describe("timeline", () => {
  it("muted notes are never scheduled", () => {
    const notes = [
      { id: "a", note: { ch: 0 as const, tick: 0, len: 240, pitch: 60, vel: 100, mute: true as const } },
      { id: "b", note: { ch: 0 as const, tick: 240, len: 240, pitch: 60, vel: 100 } },
    ];
    expect(occurrencesIn(notes, 3840, 0, 3840).map((o) => o.noteId)).toEqual(["b"]);
  });
});

describe("pattern position while the song plays", () => {
  it("is the position inside whichever clip of the pattern is playing, or null between clips", async () => {
    const { patternTickInSong } = await import("../app/playback");
    const placement = { clips: [{ tick: 3840, len: 7680 }, { tick: 15360, len: 1920 }], loopTicks: 3840 };
    expect(patternTickInSong(0, placement)).toBeNull();
    expect(patternTickInSong(3840 + 100, placement)).toBe(100);
    expect(patternTickInSong(3840 * 2 + 100, placement)).toBe(100); // second pass of the repeat
    expect(patternTickInSong(11520, placement)).toBeNull();
    expect(patternTickInSong(15360 + 1919, placement)).toBe(1919);
  });
});

describe("Cut itself", () => {
  it("a channel's cut setting is stored as 0 or 1 under its own key", async () => {
    const { parseChannelKey, readChannels } = await import("../../shared/sanitize");
    expect(parseChannelKey("3.cut")).toEqual([3, "cut"]);
    expect(readChannels([["3.cut", 1], ["4.cut", 7]]).map((c) => c.cut)).toEqual([0, 0, 0, 1, 1]);
  });
});

describe("loop range (a time selection on the ruler)", () => {
  const base: Program = {
    kind: "song",
    id: "song",
    swing: 0,
    loopTicks: 4 * BAR_TICKS,
    notes: [
      { id: "a", note: { ch: 0, tick: 0, len: 240, pitch: 60, vel: 100 } },
      { id: "b", note: { ch: 0, tick: BAR_TICKS, len: 240, pitch: 62, vel: 100 } },
      { id: "c", note: { ch: 0, tick: 2 * BAR_TICKS - 120, len: 480, pitch: 64, vel: 100 } },
      { id: "d", note: { ch: 0, tick: 2 * BAR_TICKS, len: 240, pitch: 65, vel: 100 } },
    ],
    audio: [
      { id: "v", sample: "s", tick: BAR_TICKS / 2, len: BAR_TICKS, offset: 0, gain: 1, fadeIn: 0, fadeOut: 0, speed: 1, stretchMode: "resample" },
    ],
    automation: [{ id: "x", target: "ch:0:vol", tick: 0, len: 2 * BAR_TICKS, points: [{ t: 0, v: 0 }, { t: 2 * BAR_TICKS, v: 1 }] }],
  };

  it("plays only what starts inside the range, from its start, cut at its end", () => {
    const w = windowProgram(base, BAR_TICKS, 2 * BAR_TICKS);
    expect(w.start).toBe(BAR_TICKS);
    expect(w.loopTicks).toBe(BAR_TICKS);
    expect(w.notes.map((n) => [n.id, n.note.tick, n.note.len])).toEqual([
      ["b", 0, 240],
      ["c", BAR_TICKS - 120, 120], // rings past the end: cut there
    ]);
  });

  it("an audio clip crossing the range's start joins part-way in; automation keeps its curve", () => {
    const w = windowProgram(base, BAR_TICKS, 2 * BAR_TICKS);
    expect(w.audio).toEqual([expect.objectContaining({ id: "v", tick: 0, len: BAR_TICKS / 2, skip: BAR_TICKS / 2 })]);
    const auto = w.automation[0]!;
    expect(auto).toMatchObject({ tick: 0, len: BAR_TICKS });
    // Half-way up at the range's start, as in the full song.
    expect(auto.points[0]).toEqual({ t: -BAR_TICKS, v: 0 });
  });

  it("is the same object for the same program and range; the whole length is the program itself", () => {
    expect(windowProgram(base, BAR_TICKS, 2 * BAR_TICKS)).toBe(windowProgram(base, BAR_TICKS, 2 * BAR_TICKS));
    expect(windowProgram(base, 0, base.loopTicks)).toBe(base);
  });

  it("swing keeps falling on the same 16ths when the range starts on an off-beat step", () => {
    const swung = { ...base, swing: 100, notes: [{ id: "o", note: { ch: 0, tick: STEP_TICKS, len: 60, pitch: 60, vel: 100 } }] };
    const full = occurrencesIn(swung.notes, swung.loopTicks, 0, swung.loopTicks, 100);
    const w = windowProgram(swung, STEP_TICKS, BAR_TICKS);
    const inLoop = occurrencesIn(w.notes, w.loopTicks, 0, w.loopTicks, 100, w.start);
    expect(inLoop[0]!.absTick + STEP_TICKS).toBe(full[0]!.absTick);
  });
});
