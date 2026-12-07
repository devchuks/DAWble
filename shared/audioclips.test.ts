/**
 * Audio clips (docs/03-data-model.md#audio-clips): a sample placed in the Arrangement. Cutting,
 * trimming, slipping, fades and gain only change the clip's numbers; the file is never edited.
 */
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createCommands } from "./commands";
import { createUndoManager } from "./undo";
import { getClips, getSamples, readProject, seedProject } from "./doc";
import { repairDoc } from "./repair";
import { isAudioClip, type AudioClip } from "./schema";
import { songProgram } from "../src/audio/program";

const NOW = 1_800_000_000_000;
const S = "c".repeat(64);
const loop = { id: S, info: { name: "Loop.wav", bytes: 1000, ms: 4000 } };
/** 120 BPM: 960 ticks a beat, so one tick is 0.52083 ms. */
const MS_PER_TICK = 60000 / (120 * 960);
const clip = (over: Partial<AudioClip> = {}): AudioClip => ({ sample: S, track: 0, tick: 0, len: 7680, offset: 0, gain: 0, fadeIn: 0, fadeOut: 0, ...over });

function seeded() {
  const doc = new Y.Doc();
  seedProject(doc, "p1", NOW);
  const commands = createCommands(doc, { now: () => NOW });
  commands.addSample(loop);
  return { doc, commands, undo: createUndoManager(doc, () => NOW) };
}
const audioClips = (doc: Y.Doc) => readProject(doc).clips.map((c) => c.clip).filter(isAudioClip);

describe("audio clips", () => {
  it("are placed, read back exactly, and leave a valid project", () => {
    const { doc, commands } = seeded();
    commands.addClips([clip({ track: 2, tick: 3840, gain: -3.5, fadeIn: 120 })]);
    expect(audioClips(doc)).toEqual([clip({ track: 2, tick: 3840, gain: -3.5, fadeIn: 120 })]);
    expect(repairDoc(doc, NOW)).toEqual([]);
  });

  it("cutting splits at a tick: the right part starts that much later in the file; one undo step", () => {
    const { doc, commands, undo } = seeded();
    const [id] = commands.addClips([clip({ fadeIn: 50, fadeOut: 80 })]);
    const right = commands.cutClip(id!, 1920, MS_PER_TICK);
    expect(right).not.toBeNull();
    const [a, b] = audioClips(doc);
    expect(a).toMatchObject({ tick: 0, len: 1920, offset: 0, fadeIn: 50, fadeOut: 0 });
    expect(b).toMatchObject({ tick: 1920, len: 5760, offset: 1000, fadeIn: 0, fadeOut: 80 });
    undo.undo();
    expect(audioClips(doc)).toEqual([clip({ fadeIn: 50, fadeOut: 80 })]);
  });

  it("a cut outside the clip does nothing (pattern clips can be cut since 30 Nov 2026)", () => {
    const { doc, commands } = seeded();
    const [id] = commands.addClips([clip()]);
    const [pat] = commands.addClips([{ pattern: "p1", track: 1, tick: 0, len: 3840 }]);
    expect(commands.cutClip(id!, 0, MS_PER_TICK)).toBeNull();
    expect(commands.cutClip(id!, 7680, MS_PER_TICK)).toBeNull();
    expect(commands.cutClip(pat!, 0, MS_PER_TICK)).toBeNull();
    expect(readProject(doc).clips).toHaveLength(2);
  });

  it("offset, gain, fades and mute change by edit; values are kept in range", () => {
    const { doc, commands } = seeded();
    const [id] = commands.addClips([clip()]);
    commands.updateClips([{ id: id!, patch: { offset: 250, gain: 99, fadeOut: -5, mute: true } }]);
    expect(audioClips(doc)[0]).toMatchObject({ offset: 250, gain: 12, fadeOut: 0, mute: true });
    commands.updateClips([{ id: id!, patch: { mute: false } }]);
    expect(audioClips(doc)[0]!.mute).toBeUndefined();
  });

  it("pattern clips ignore audio fields", () => {
    const { doc, commands } = seeded();
    const [id] = commands.addClips([{ pattern: "p1", track: 0, tick: 0, len: 3840 }]);
    commands.updateClips([{ id: id!, patch: { gain: -6, offset: 100, tick: 3840 } }]);
    expect(readProject(doc).clips[0]!.clip).toEqual({ pattern: "p1", track: 0, tick: 3840, len: 3840 });
  });

  it("places a new channel and two clips in one step and restores them together after channel deletion", () => {
    const { doc, commands, undo } = seeded();
    commands.placeAudioClips([{ sample: loop, placement: clip() }, { sample: loop, placement: clip({ tick: 7680 }) }]);
    const channel = readProject(doc).channels.find((item) => item.audioClip);
    expect(channel?.sample).toBe(S);
    expect(audioClips(doc).map((item) => item.channel)).toEqual([channel?.ch, channel?.ch]);
    expect(repairDoc(doc, NOW)).toEqual([]);
    undo.undo();
    expect(audioClips(doc)).toHaveLength(0);
    undo.redo();
    expect(audioClips(doc)).toHaveLength(2);
    commands.deleteChannel(channel!.ch);
    expect(audioClips(doc)).toHaveLength(0);
    undo.undo();
    expect(audioClips(doc)).toHaveLength(2);
    expect(readProject(doc).channels.find((item) => item.ch === channel!.ch)?.deleted).toBeNull();
  });

  it("uses the Audio Clip channel as the source when replacing samples or pasting a stale copy", () => {
    const { doc, commands, undo } = seeded();
    const [id] = commands.placeAudioClips([{ sample: loop, placement: clip() }]);
    const original = audioClips(doc)[0]!;
    const replacement = { id: "b".repeat(64), info: { name: "Replacement.wav", bytes: 1000, ms: 2000 } };
    commands.setChannelSample(original.channel!, replacement);
    expect(audioClips(doc)[0]!.sample).toBe(replacement.id);
    commands.addClips([{ ...original, tick: 7680 }]);
    expect(audioClips(doc)[1]!.sample).toBe(replacement.id);
    getClips(doc).set(id!, original);
    expect(repairDoc(doc, NOW)).toEqual([`clip ${id} matched to its Audio Clip channel sample`]);
    expect(audioClips(doc)[0]!.sample).toBe(replacement.id);
    undo.undo();
    expect(audioClips(doc)).toHaveLength(1);
    undo.undo();
    expect(audioClips(doc)[0]!.sample).toBe(S);
  });
});

describe("server repair: audio clips", () => {
  it("fixes what it can, removes what it can't", () => {
    const { doc, commands } = seeded();
    commands.addClips([clip()]);
    const clips = getClips(doc);
    clips.set("loud", { ...clip(), gain: 40, extra: 1 });
    clips.set("badsample", { ...clip(), sample: "nope" });
    const fixes = repairDoc(doc, NOW).sort();
    expect(fixes).toEqual(["clip badsample removed", "clip loud clamped"]);
    expect(clips.get("loud")).toEqual(clip({ gain: 12 }));
    expect(repairDoc(doc, NOW)).toEqual([]);
  });

  it("an audio clip whose sample isn't in the project is removed (mandatory reference)", () => {
    const { doc, commands } = seeded();
    commands.addClips([clip()]);
    getSamples(doc).delete(S);
    const fixes = repairDoc(doc, NOW);
    expect(fixes.some((f) => f.includes(`sample ${S} isn't in the project`))).toBe(true);
    expect(readProject(doc).clips).toEqual([]);
  });
});

describe("project sample deletion", () => {
  it("checks current usage and removes the sample and its references in one undoable edit", () => {
    const { doc, commands, undo } = seeded();
    commands.placeAudioClips([{ sample: loop, placement: clip() }]);
    const channel = audioClips(doc)[0]!.channel!;
    expect(commands.removeSample(S)).toEqual({ channels: 1, clips: 1, removed: false });
    commands.addClips([clip({ channel, tick: 7680 })]);
    expect(commands.removeSample(S, { channels: 1, clips: 1 })).toEqual({ channels: 1, clips: 2, removed: false });
    expect(commands.removeSample(S, { channels: 1, clips: 2 })).toEqual({ channels: 1, clips: 2, removed: true });
    expect(readProject(doc).samples).toHaveLength(0);
    expect(readProject(doc).channels.find((item) => item.ch === channel)?.sample).toBeNull();
    expect(audioClips(doc)).toHaveLength(0);
    undo.undo();
    expect(readProject(doc).samples.map(({ id }) => id)).toEqual([S]);
    expect(audioClips(doc)).toHaveLength(2);
    undo.redo();
    expect(readProject(doc).samples).toHaveLength(0);
    expect(audioClips(doc)).toHaveLength(0);
  });

  it("redo keeps a sample that a partner started using after the delete was undone", () => {
    const { doc, commands, undo } = seeded();
    expect(commands.removeSample(S)).toEqual({ channels: 0, clips: 0, removed: true });
    undo.undo();
    getClips(doc).set("partner", clip());
    undo.redo();
    expect(readProject(doc).samples.map(({ id }) => id)).toEqual([S]);
    expect(audioClips(doc)).toEqual([clip()]);
  });
});

describe("the song program: audio events", () => {
  it("lists audio clips with their offset in seconds and gain as a factor; muted ones are silent", () => {
    const { doc, commands } = seeded();
    commands.addClips([clip({ tick: 3840, offset: 500, gain: -6, fadeIn: 100 }), clip({ track: 1, mute: true }), clip({ track: 2 })]);
    const p = readProject(doc);
    const program = songProgram(p.clips, p.patterns, new Set([2]));
    expect(program.audio).toHaveLength(1);
    expect(program.audio[0]).toMatchObject({ sample: S, tick: 3840, len: 7680, offset: 0.5, fadeIn: 0.1 });
    expect(program.audio[0]!.gain).toBeCloseTo(0.501, 3);
    expect(program.notes).toEqual([]);
    expect(program.loopTicks).toBe(3840 * 3);
  });
});

describe("stretched audio clips (FL's resample stretch)", () => {
  it("speed is stored only when it isn't 1, kept within 0.25–4", () => {
    const { doc, commands } = seeded();
    const [id] = commands.addClips([clip()]);
    commands.updateClips([{ id: id!, patch: { speed: 2, len: 3840 } }]);
    expect(audioClips(doc)[0]).toMatchObject({ speed: 2, len: 3840 });
    commands.updateClips([{ id: id!, patch: { speed: 9 } }]);
    expect(audioClips(doc)[0]!.speed).toBe(4);
    commands.updateClips([{ id: id!, patch: { speed: 1 } }]);
    expect(audioClips(doc)[0]).not.toHaveProperty("speed");
    expect(repairDoc(doc, NOW)).toEqual([]);
  });

  it("cutting a stretched clip moves through the file at its speed", () => {
    const { doc, commands } = seeded();
    const [id] = commands.addClips([clip({ speed: 2 })]);
    commands.cutClip(id!, 1920, MS_PER_TICK);
    expect(audioClips(doc)[1]).toMatchObject({ tick: 1920, offset: 2000, speed: 2 });
  });

  it("the song program carries the speed", () => {
    const { doc, commands } = seeded();
    commands.addClips([clip({ speed: 0.5 })]);
    const p = readProject(doc);
    expect(songProgram(p.clips, p.patterns).audio[0]).toMatchObject({ speed: 0.5, stretchMode: "resample" });
  });

  it("cutting a tempo-fitted clip keeps the source offset after changing project tempo", () => {
    const { doc, commands } = seeded();
    const [id] = commands.addClips([clip({ fitTempo: 120, speed: 0.5, stretchMode: "stretch" })]);
    commands.cutClip(id!, 960, 60000 / (180 * 960));
    expect(audioClips(doc)[1]).toMatchObject({ offset: 250, fitTempo: 120, speed: 0.5, stretchMode: "stretch" });
    expect(repairDoc(doc, NOW)).toEqual([]);
  });
});
