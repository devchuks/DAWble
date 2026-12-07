import { describe, expect, it } from "vitest";
import { midiChannels, readMidi, vlq, writeMidi } from "./midi";
import { midiToTracks } from "./project";

const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join(" ");

describe("MIDI files", () => {
  it("variable-length numbers match the SMF spec's examples", () => {
    expect(vlq(0)).toEqual([0x00]);
    expect(vlq(0x40)).toEqual([0x40]);
    expect(vlq(0x7f)).toEqual([0x7f]);
    expect(vlq(0x80)).toEqual([0x81, 0x00]);
    expect(vlq(0x2000)).toEqual([0xc0, 0x00]);
    expect(vlq(0x3fff)).toEqual([0xff, 0x7f]);
    expect(vlq(0x100000)).toEqual([0xc0, 0x80, 0x00]);
    expect(vlq(0x0fffffff)).toEqual([0xff, 0xff, 0xff, 0x7f]);
  });

  it("writes the exact bytes of a one-note file at 120 BPM", () => {
    const file = writeMidi([{ name: "K", notes: [{ tick: 0, len: 960, pitch: 60, vel: 100 }] }], 120);
    expect(hex(file)).toBe(
      [
        "4d 54 68 64 00 00 00 06 00 01 00 02 03 c0", // MThd, format 1, 2 tracks, 960 per beat
        "4d 54 72 6b 00 00 00 0b 00 ff 51 03 07 a1 20 00 ff 2f 00", // tempo 500 000 µs
        "4d 54 72 6b 00 00 00 12 00 ff 03 01 4b 00 90 3c 64 87 40 80 3c 00 00 ff 2f 00", // 18 bytes: "K", C4 on, 960 later off
      ].join(" "),
    );
  });

  it("reads back what it wrote: names, notes, tempo", () => {
    const tracks = [
      { name: "Kick", notes: [{ tick: 0, len: 240, pitch: 60, vel: 100 }, { tick: 960, len: 240, pitch: 60, vel: 90 }] },
      { name: "Keys", notes: [{ tick: 480, len: 1440, pitch: 64, vel: 70 }, { tick: 480, len: 1440, pitch: 67, vel: 70 }] },
    ];
    const read = readMidi(writeMidi(tracks, 140));
    expect(read.ppq).toBe(960);
    expect(read.bpm).toBeCloseTo(140, 1);
    // Each track on its own MIDI channel (1 and 2).
    expect(read.tracks).toEqual(tracks.map((t, i) => ({ ...t, notes: t.notes.map((n) => ({ ...n, channel: i })) })));
  });

  it("reads running status, note-on with velocity 0 as note-off, and other resolutions (format 0)", () => {
    // Format 0, 96 per beat: on C4 (running status) on E4, then both off as velocity-0 note-ons.
    const body = [0x00, 0x90, 0x3c, 0x50, 0x00, 0x40, 0x50, 0x60, 0x3c, 0x00, 0x00, 0x40, 0x00, 0x00, 0xff, 0x2f, 0x00];
    const bytes = new Uint8Array([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0, 96, 0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, body.length, ...body]);
    const read = readMidi(bytes);
    expect(read.ppq).toBe(96);
    expect(read.tracks[0]!.notes).toEqual([
      { tick: 0, len: 96, pitch: 60, vel: 80, channel: 0 },
      { tick: 0, len: 96, pitch: 64, vel: 80, channel: 0 },
    ]);
  });

  it("refuses what isn't a MIDI file", () => {
    expect(() => readMidi(new TextEncoder().encode("not midi at all"))).toThrow(/not a MIDI file/);
  });

  /** A one-track (format 0) file from raw events, 96 ticks per beat. */
  const oneTrack = (events: number[]) =>
    new Uint8Array([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0, 96, 0x4d, 0x54, 0x72, 0x6b, 0, 0, (events.length + 4) >> 8, (events.length + 4) & 0xff, ...events, 0x00, 0xff, 0x2f, 0x00]);

  it("a single-track General MIDI file becomes one channel per MIDI channel, drums marked (finding 22)", () => {
    // Piano on channel 1, a kick on channel 10.
    const bytes = oneTrack([0x00, 0x90, 60, 90, 0x00, 0x99, 36, 100, 0x60, 0x80, 60, 0, 0x00, 0x89, 36, 0]);
    const { tracks, cut } = midiToTracks(bytes);
    expect(cut).toBe(0);
    expect(tracks.map((t) => [t.name, t.drums ?? false, t.notes.map((n) => n.pitch)])).toEqual([
      ["MIDI 1 ch 1", false, [60]],
      ["MIDI 1 drums", true, [36]],
    ]);
  });

  it("a note with no note-off lasts to the end of its track instead of being lost", () => {
    const bytes = oneTrack([0x00, 0x90, 64, 80, 0x83, 0x00, 0xff, 0x01, 0x00]); // on, then 384 ticks later a text event
    expect(readMidi(bytes).tracks[0]!.notes).toEqual([{ tick: 0, len: 384, pitch: 64, vel: 80, channel: 0 }]);
  });

  it("notes past 16 bars are counted, so the import can say they were left out", () => {
    const far = 17 * 4 * 96; // bar 18 at 96 per beat
    const v = [];
    for (let d = far; d > 0; d >>= 7) v.unshift(d & 0x7f);
    const delta = v.map((b, i) => (i < v.length - 1 ? b | 0x80 : b));
    const bytes = oneTrack([0x00, 0x90, 60, 90, 0x60, 0x80, 60, 0, ...delta, 0x90, 62, 90, 0x60, 0x80, 62, 0]);
    const { tracks, cut } = midiToTracks(bytes);
    expect(tracks[0]!.notes.map((n) => n.pitch)).toEqual([60]);
    expect(cut).toBe(1);
  });

  it("export never puts a non-drum track on MIDI channel 10; drum tracks go there (finding 23)", () => {
    const ten = Array.from({ length: 12 }, (_, i) => ({ drums: i === 4 }));
    const channels = midiChannels(ten);
    expect(channels.filter((c, i) => c === 9 && !ten[i]!.drums)).toEqual([]);
    expect(channels[4]).toBe(9);
    const read = readMidi(writeMidi(ten.map((t, i) => ({ name: `T${i}`, ...t, notes: [{ tick: 0, len: 96, pitch: 60, vel: 90 }] })), 120));
    expect(read.tracks.flatMap((t, i) => (t.notes[0]!.channel === 9 && i !== 4 ? [i] : []))).toEqual([]);
  });
});
