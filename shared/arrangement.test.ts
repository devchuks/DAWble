/**
 * Note mute, Slice, channel settings and Arrangement clips (added 27 Nov 2026): the sanitiser,
 * the commands, undo, server repair, and two peers editing at once.
 */
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createCommands } from "./commands";
import { createUndoManager } from "./undo";
import { repairDoc } from "./repair";
import { Network } from "./test/network";
import { songProgram } from "../src/audio/program";
import {
  TEMPLATE_CHANNELS,
  canonicalJson,
  getChannels,
  getMeta,
  getClips,
  getPattern,
  getNotes,
  purgeBin,
  readProject,
  seedProject,
  SERVER,
} from "./doc";
import {
  isValidChannelField,
  isValidClip,
  isValidNote,
  parseChannelKey,
  readChannels,
  readClip,
  readNote,
  sameNote,
} from "./sanitize";
import { BIN_MS, DEFAULT_CHANNEL, SONG_MAX_TICKS, TRACK_COUNT, type PatternClip } from "./schema";

const NOW = 1_800_000_000_000;
const P = "p1";

/** A new project with only the five built-in channels (older projects; most tests here). */
function seeded() {
  const doc = new Y.Doc();
  seedProject(doc, P, NOW, { template: false });
  let n = 0;
  const commands = createCommands(doc, { newId: () => `id${n++}`, now: () => NOW });
  return { doc, commands, undo: createUndoManager(doc, () => NOW) };
}

describe("note mute", () => {
  it("is optional, only true, and part of a note's identity", () => {
    const base = { ch: 0, tick: 0, len: 240, pitch: 60, vel: 100 };
    expect(isValidNote(base)).toBe(true);
    expect(isValidNote({ ...base, mute: true })).toBe(true);
    expect(isValidNote({ ...base, mute: false })).toBe(false);
    expect(isValidNote({ ...base, mute: 1 })).toBe(false);
    expect(readNote({ ...base, mute: "yes" })).toEqual(base);
    expect(readNote({ ...base, mute: true })).toEqual({ ...base, mute: true });
    expect(sameNote(readNote(base)!, readNote({ ...base, mute: true })!)).toBe(false);
  });

  it("updateNotes mutes and unmutes; undo restores", () => {
    const { doc, commands, undo } = seeded();
    const id = commands.addNote(P, { ch: 4, tick: 0, len: 960, pitch: 60 })!;
    commands.updateNotes(P, [{ id, patch: { mute: true } }], "Mute");
    expect(readNote(getNotes(getPattern(doc, P)!)!.get(id))!.mute).toBe(true);
    commands.updateNotes(P, [{ id, patch: { mute: false } }], "Unmute");
    expect(getNotes(getPattern(doc, P)!)!.get(id)).not.toHaveProperty("mute");
    undo.undo();
    expect(readNote(getNotes(getPattern(doc, P)!)!.get(id))!.mute).toBe(true);
    expect(repairDoc(doc, NOW)).toEqual([]);
  });
});

describe("slice", () => {
  it("cuts only notes that span the tick, keeping pitch, velocity and mute; one undo step", () => {
    const { doc, commands, undo } = seeded();
    const a = commands.addNote(P, { ch: 4, tick: 0, len: 960, pitch: 62, vel: 90, mute: true })!;
    const b = commands.addNote(P, { ch: 4, tick: 480, len: 240, pitch: 64 })!; // ends at 720: not crossing 720
    const made = commands.sliceNotes(P, [a, b], 720);
    expect(made).toHaveLength(1);
    const notes = readProject(doc).patterns[0]!.notes;
    expect(notes.map((n) => [n.note.tick, n.note.len, n.note.pitch])).toEqual([
      [0, 720, 62],
      [480, 240, 64],
      [720, 240, 62],
    ]);
    const right = notes.find((n) => n.id === made[0])!.note;
    expect(right).toMatchObject({ vel: 90, mute: true });
    undo.undo();
    expect(readProject(doc).patterns[0]!.notes).toHaveLength(2);
    expect(readNote(getNotes(getPattern(doc, P)!)!.get(a))!.len).toBe(960);
  });

  it("skips notes a partner is holding", () => {
    const { commands } = seeded();
    const a = commands.addNote(P, { ch: 4, tick: 0, len: 960, pitch: 60 })!;
    expect(commands.sliceNotes(P, [a], 480, () => true)).toEqual([]);
  });
});

describe("channel settings", () => {
  it("parses only known keys and clamps values", () => {
    expect(parseChannelKey("3.vol")).toEqual([3, "vol"]);
    expect(parseChannelKey("123456.vol")).toEqual([123456, "vol"]);
    expect(parseChannelKey("-1.vol")).toBeNull();
    expect(parseChannelKey("3.colour")).toBeNull();
    expect(isValidChannelField("pan", -100)).toBe(true);
    expect(isValidChannelField("pan", -101)).toBe(false);
    expect(isValidChannelField("vol", 50.5)).toBe(false);
    const read = readChannels([
      ["0.vol", 500],
      ["1.pan", -30],
      ["2.root", "x"],
      ["junk", 1],
    ]);
    expect(read[0]).toMatchObject({ ...DEFAULT_CHANNEL, vol: 125, name: "Kick", instrument: "kick", color: 0 });
    expect(read[1]).toMatchObject({ ...DEFAULT_CHANNEL, pan: -30 });
    expect(read[2]).toMatchObject(DEFAULT_CHANNEL);
    expect(read.map((c) => c.ch)).toEqual([0, 1, 2, 3, 4]);
  });

  it("setChannel writes one key per changed field, labelled, and undo goes back to the default", () => {
    const { doc, commands, undo } = seeded();
    const labels: string[] = [];
    undo.onChange(({ step }) => labels.push(step.label));
    commands.setChannel(3, { vol: 80 });
    commands.setChannel(3, { vol: 80 }); // no change, no edit
    expect(undo.undoDepth).toBe(1);
    commands.setChannel(3, { pan: 25, root: 48 });
    expect(readProject(doc).channels[3]).toMatchObject({ ch: 3, vol: 80, pan: 25, root: 48, fine: 0, cut: 0 });
    undo.undo();
    undo.undo();
    expect(labels).toEqual(["Change 808 settings", "Change 808 volume"]);
    expect(readProject(doc).channels[3]).toMatchObject(DEFAULT_CHANNEL);
    expect(getChannels(doc).size).toBe(0);
  });

  it("two people changing different settings of one channel at once both win", () => {
    const net = new Network(2);
    seedProject(net.peer(0).doc, P, net.now());
    net.flush();
    net.peer(0).commands.setChannel(0, { vol: 70 });
    net.peer(1).commands.setChannel(0, { pan: -40 });
    net.flush();
    const a = readProject(net.peer(0).doc);
    expect(a.channels[0]).toMatchObject({ vol: 70, pan: -40 });
    expect(canonicalJson(readProject(net.peer(1).doc))).toBe(canonicalJson(a));
  });

  it("server repair clamps bad values and removes unknown keys", () => {
    const { doc } = seeded();
    getChannels(doc).set("0.vol", 999);
    getChannels(doc).set("1.pan", 2.5);
    getChannels(doc).set("hack", "x");
    const fixes = repairDoc(doc, NOW);
    expect(fixes).toHaveLength(3);
    expect(getChannels(doc).get("0.vol")).toBe(125);
    expect(getChannels(doc).get("1.pan")).toBe(3);
    expect(getChannels(doc).has("hack")).toBe(false);
    expect(repairDoc(doc, NOW)).toEqual([]);
  });
});

describe("clips", () => {
  const clip = { pattern: P, track: 2, tick: 3840, len: 7680 };

  it("validates shape and range", () => {
    expect(isValidClip(clip)).toBe(true);
    expect(isValidClip({ ...clip, extra: 1 })).toBe(false);
    expect(isValidClip({ ...clip, track: TRACK_COUNT })).toBe(false);
    expect(isValidClip({ ...clip, tick: SONG_MAX_TICKS - 10 })).toBe(false); // runs past the end
    expect(isValidClip({ ...clip, pattern: "<script>" })).toBe(false);
    expect(readClip({ ...clip, track: 99, len: -5 })).toEqual({ ...clip, track: TRACK_COUNT - 1, len: 1 });
    expect(readClip({ ...clip, pattern: 7 })).toBeNull();
  });

  it("add, move, resize and delete are one undo step each", () => {
    const { doc, commands, undo } = seeded();
    const [id] = commands.addClips([clip], "Place");
    commands.updateClips([{ id: id!, patch: { tick: 0, track: 0 } }], "Move");
    commands.updateClips([{ id: id!, patch: { len: 3840 } }], "Resize");
    expect(readProject(doc).clips).toEqual([{ id, clip: { pattern: P, track: 0, tick: 0, len: 3840 } }]);
    undo.undo();
    undo.undo();
    expect(readProject(doc).clips[0]!.clip).toEqual(clip);
    undo.undo();
    expect(readProject(doc).clips).toEqual([]);
    undo.redo();
    expect(readProject(doc).clips).toHaveLength(1);
    commands.deleteClips([id!]);
    expect(readProject(doc).clips).toEqual([]);
    undo.undo();
    expect(readProject(doc).clips).toHaveLength(1);
  });

  it("server repair keeps clips of binned patterns, removes clips of missing ones, and clamps", () => {
    const { doc, commands } = seeded();
    commands.addClips([clip]);
    commands.deletePattern(P); // binned: the clip stays, hatched and silent
    getClips(doc).set("orphan", { ...clip, pattern: "gone" });
    getClips(doc).set("wide", { ...clip, track: 40 });
    getClips(doc).set("junk", "x");
    const fixes = repairDoc(doc, NOW);
    expect(fixes.sort()).toEqual(["clip junk removed", "clip orphan removed: pattern gone doesn't exist", "clip wide clamped"]);
    expect([...getClips(doc).keys()].sort()).toEqual(["id0", "wide"]);
    expect(repairDoc(doc, NOW)).toEqual([]);
  });

  it("emptying the bin removes the pattern's clips too", () => {
    const { doc, commands } = seeded();
    commands.addClips([clip]);
    commands.deletePattern(P);
    purgeBin(doc, NOW + BIN_MS + 1);
    expect(readProject(doc).clips).toEqual([]);
  });

  it("two people placing clips at once both keep theirs; moving the same clip settles on one", () => {
    const net = new Network(2);
    seedProject(net.peer(0).doc, P, net.now());
    net.flush();
    const [id] = net.peer(0).commands.addClips([clip]);
    net.flush();
    net.peer(0).commands.addClips([{ ...clip, track: 5 }]);
    net.peer(1).commands.addClips([{ ...clip, track: 6 }]);
    net.peer(0).commands.updateClips([{ id: id!, patch: { tick: 0 } }]);
    net.peer(1).commands.updateClips([{ id: id!, patch: { tick: 7680 } }]);
    net.flush();
    const a = readProject(net.peer(0).doc);
    expect(a.clips).toHaveLength(3);
    expect(canonicalJson(readProject(net.peer(1).doc))).toBe(canonicalJson(a));
  });
});

describe("new project template", () => {
  it("starts with Kick, Snare, Clap, Closed hat, Open hat, Perc, 808, Keys, Pad and Pluck; server repair leaves it alone", () => {
    const doc = new Y.Doc();
    seedProject(doc, P, NOW);
    const live = readChannels(getChannels(doc).entries()).filter((c) => c.deleted === null);
    expect(live.map((c) => [c.name, c.instrument])).toEqual([
      ["Kick", "kick"],
      ["Snare", "snare"],
      ["Clap", "clap"],
      ["Closed hat", "hat"],
      ["Open hat", "ohat"],
      ["Perc", "rim"],
      ["808", "bass"],
      ["Keys", "keys"],
      ["Pad", "pad"],
      ["Pluck", "pluck"],
    ]);
    expect(new Set(live.map((c) => c.color)).size).toBe(live.length);
    expect(TEMPLATE_CHANNELS.every((t) => t.ch >= 1000)).toBe(true);
    expect(repairDoc(doc, NOW)).toEqual([]);
  });
});

describe("pattern clips: cut, start, make unique, colour", () => {
  it("cutting a pattern clip gives a right half that starts that far into the pattern; the song plays the same notes", () => {
    const { doc, commands, undo } = seeded();
    // Notes on steps 1 and 9 of a 16-step pattern.
    commands.addNote(P, { ch: 0, pitch: 60, tick: 0, len: 240, vel: 100 });
    commands.addNote(P, { ch: 0, pitch: 62, tick: 1920, len: 240, vel: 100 });
    const [id] = commands.addClips([{ pattern: P, track: 0, tick: 0, len: 3840 * 2 }]);
    const ticks = () => {
      const p = readProject(doc);
      return songProgram(p.clips, p.patterns, new Set(), 0).notes.map((n) => [n.note.tick, n.note.pitch]);
    };
    const before = ticks();
    const right = commands.cutClips([id!], 960, 1)[0]!;
    expect(readProject(doc).clips.find((c) => c.id === right)!.clip).toEqual({ pattern: P, track: 0, tick: 960, len: 3840 * 2 - 960, start: 960 });
    expect(ticks()).toEqual(before);
    // Trimmed from the left past the first note: it no longer plays.
    commands.updateClips([{ id: id!, patch: { tick: 480, len: 480, start: 480 } }], "Trim");
    expect(ticks().filter(([t]) => t! < 960)).toEqual([]);
    undo.undo();
    undo.undo();
    expect(readProject(doc).clips).toHaveLength(1);
    expect(isValidClip({ pattern: P, track: 0, tick: 0, len: 10, start: 5 })).toBe(true);
    expect(isValidClip({ pattern: P, track: 0, tick: 0, len: 10, start: 0 })).toBe(false); // 0 is stored as absent
    expect(readClip({ pattern: P, track: 0, tick: 0, len: 10, start: -3 })).toEqual({ pattern: P, track: 0, tick: 0, len: 10 });
  });

  it("make unique gives the clips their own copy of the pattern, in one undo step", () => {
    const { doc, commands, undo } = seeded();
    commands.addNote(P, { ch: 0, pitch: 60, tick: 0, len: 240, vel: 100 });
    commands.setPatternColor(P, 3);
    const [a, b] = commands.addClips([{ pattern: P, track: 0, tick: 0, len: 3840 }, { pattern: P, track: 1, tick: 0, len: 3840 }]);
    const [copy] = commands.makeUnique([b!]);
    const p = readProject(doc);
    expect(p.clips.find((c) => c.id === a)!.clip).toMatchObject({ pattern: P });
    expect(p.clips.find((c) => c.id === b)!.clip).toMatchObject({ pattern: copy });
    const made = p.patterns.find((x) => x.id === copy)!;
    expect(made.notes.map((n) => n.note.pitch)).toEqual([60]);
    expect(made.color).toBe(3);
    expect(made.name).toBe("Pattern 1 copy");
    undo.undo();
    expect(readProject(doc).clips.find((c) => c.id === b)!.clip).toMatchObject({ pattern: P });
  });

  it("pattern colour: set, cleared, and repaired when invalid", () => {
    const { doc, commands } = seeded();
    commands.setPatternColor(P, 5);
    expect(readProject(doc).patterns[0]!.color).toBe(5);
    commands.setPatternColor(P, null);
    expect(readProject(doc).patterns[0]!.color).toBeNull();
    getPattern(doc, P)!.set("color", 99);
    expect(repairDoc(doc, NOW)).toEqual([`pattern ${P} colour removed`]);
  });
});

describe("project key (scale highlighting)", () => {
  it("setKey writes root and scale in one edit; undo clears it; bad values are refused", () => {
    const { doc, commands, undo } = seeded();
    expect(readProject(doc).key).toBeNull();
    commands.setKey({ root: 9, scale: "minor" });
    expect(readProject(doc).key).toEqual({ root: 9, scale: "minor" });
    commands.setKey({ root: 2, scale: "nonsense" });
    commands.setKey({ root: 12, scale: "major" });
    expect(readProject(doc).key).toEqual({ root: 9, scale: "minor" });
    expect(undo.undoDepth).toBe(1);
    undo.undo();
    expect(readProject(doc).key).toBeNull();
    expect(repairDoc(doc, NOW)).toEqual([]);
  });

  it("server repair removes an unknown scale and fixes a bad root", () => {
    const { doc } = seeded();
    getMeta(doc).set("scale", "major");
    getMeta(doc).set("keyRoot", 40);
    expect(repairDoc(doc, NOW)).toEqual(["keyRoot fixed"]);
    expect(readProject(doc).key).toEqual({ root: 0, scale: "major" });
    getMeta(doc).set("scale", "<x>");
    repairDoc(doc, NOW);
    expect(getMeta(doc).has("scale")).toBe(false);
    expect(getMeta(doc).has("keyRoot")).toBe(false);
  });
});

describe("split by channel", () => {
  it("makes one pattern per channel, replaces its clips track by track, bins the original; one undo restores it all", () => {
    const { doc, commands, undo } = seeded();
    commands.renamePattern(P, "Beat");
    commands.setPatternLength(P, 32);
    commands.setSteps(P, 0, [{ step: 0, on: true }, { step: 8, on: true }]);
    commands.addNote(P, { ch: 4, tick: 960, len: 480, pitch: 64 });
    commands.addClips([{ pattern: P, track: 2, tick: 3840, len: 7680 }]);
    const before = canonicalJson(readProject(doc));
    const made = commands.splitPatternByChannel(P);
    expect(made).toHaveLength(2);
    const project = readProject(doc);
    const kick = project.patterns.find((p) => p.id === made[0])!;
    const keys = project.patterns.find((p) => p.id === made[1])!;
    expect([kick.name, keys.name]).toEqual(["Beat - Kick", "Beat - Keys"]);
    expect([kick.lengthSteps, keys.lengthSteps]).toEqual([32, 32]);
    expect(kick.notes.map((n) => n.note.tick)).toEqual([0, 1920]);
    expect(keys.notes.map((n) => n.note.pitch)).toEqual([64]);
    expect(project.patterns.find((p) => p.id === P)!.deleted).not.toBeNull();
    expect(project.clips.map((c) => [(c.clip as PatternClip).pattern, c.clip.track, c.clip.tick, c.clip.len])).toEqual([
      [made[0], 2, 3840, 7680],
      [made[1], 3, 3840, 7680],
    ]);
    expect(repairDoc(doc, NOW)).toEqual([]);
    undo.undo();
    const after = readProject(doc);
    expect(after.clips.map((c) => (c.clip as PatternClip).pattern)).toEqual([P]);
    expect(after.patterns.find((p) => p.id === P)!.deleted).toBeNull();
    // The split-off patterns go to the bin (undo never destroys a pattern).
    expect(after.patterns.filter((p) => made.includes(p.id)).every((p) => p.deleted !== null)).toBe(true);
    expect(canonicalJson({ ...after, patterns: after.patterns.filter((p) => !made.includes(p.id)) })).toBe(before);
  });

  it("does nothing for a pattern with one channel", () => {
    const { commands, undo } = seeded();
    commands.setSteps(P, 0, [{ step: 0, on: true }]);
    expect(commands.splitPatternByChannel(P)).toEqual([]);
    expect(undo.undoDepth).toBe(1);
  });
});

describe("undo after the server stamps the bin time", () => {
  it("undoing a delete restores the pattern even though the server rewrote its bin time", () => {
    const { doc, commands, undo } = seeded();
    commands.deletePattern(P);
    // The server replaces the browser's timestamp with its own clock.
    doc.transact(() => getPattern(doc, P)!.set("deleted", NOW + 1234), SERVER);
    undo.undo();
    expect(readProject(doc).patterns[0]!.deleted).toBeNull();
  });
});

describe("channels (add, rename, colour, instrument, move, delete)", () => {
  const ids = () => {
    let n = 5000;
    return () => n++;
  };
  function withChannels() {
    const doc = new Y.Doc();
    seedProject(doc, P, NOW, { template: false });
    let k = 0;
    const commands = createCommands(doc, { newId: () => `id${k++}`, now: () => NOW, newChannelId: ids() });
    return { doc, commands, undo: createUndoManager(doc, () => NOW) };
  }
  const live = (doc: Y.Doc) => readProject(doc).channels.filter((c) => c.deleted === null);

  it("a new project has the 5 built-in channels in order", () => {
    const { doc } = withChannels();
    expect(live(doc).map((c) => [c.ch, c.name, c.instrument, c.color])).toEqual([
      [0, "Kick", "kick", 0],
      [1, "Clap", "clap", 1],
      [2, "Hat", "hat", 2],
      [3, "808", "bass", 3],
      [4, "Keys", "keys", 4],
    ]);
  });

  it("adds a channel at the end, or after another; with a free colour and the instrument's name", () => {
    const { doc, commands } = withChannels();
    const a = commands.addChannel("keys")!;
    const b = commands.addChannel("hat", 1)!;
    expect(live(doc).map((c) => c.ch)).toEqual([0, 1, b, 2, 3, 4, a]);
    expect(live(doc).find((c) => c.ch === a)).toMatchObject({ name: "Keys", instrument: "keys", color: 5 });
    expect(live(doc).find((c) => c.ch === b)!.color).toBe(6);
    expect(repairDoc(doc, NOW)).toEqual([]);
  });

  it("notes on an added channel are valid and survive repair", () => {
    const { doc, commands } = withChannels();
    const ch = commands.addChannel("bass")!;
    commands.setSteps(P, ch, [{ step: 0, on: true }]);
    expect(repairDoc(doc, NOW)).toEqual([]);
    expect(readProject(doc).patterns[0]!.notes.map((n) => n.note.ch)).toEqual([ch]);
  });

  it("rename, colour, instrument and move are one undo step each", () => {
    const { doc, commands, undo } = withChannels();
    commands.renameChannel(3, "  Sub   bass ");
    commands.setChannelColor(3, 9);
    commands.setChannelInstrument(3, "keys");
    commands.moveChannel(3, -1);
    expect(live(doc).map((c) => c.ch)).toEqual([0, 1, 3, 2, 4]);
    expect(live(doc).find((c) => c.ch === 3)).toMatchObject({ name: "Sub bass", color: 9, instrument: "keys" });
    for (let i = 0; i < 4; i++) undo.undo();
    expect(live(doc).find((c) => c.ch === 3)).toMatchObject({ name: "808", color: 3, instrument: "bass", order: 3 });
    expect(getChannels(doc).size).toBe(0);
  });

  it("delete hides a channel and keeps its notes; restore and undo bring it back; the last can't go", () => {
    const { doc, commands, undo } = withChannels();
    commands.setSteps(P, 0, [{ step: 0, on: true }]);
    commands.deleteChannel(0);
    expect(live(doc).map((c) => c.ch)).toEqual([1, 2, 3, 4]);
    expect(readProject(doc).patterns[0]!.notes).toHaveLength(1);
    commands.restoreChannel(0);
    expect(live(doc)).toHaveLength(5);
    commands.deleteChannel(0);
    undo.undo();
    expect(live(doc)).toHaveLength(5);
    for (const ch of [0, 1, 2, 3]) commands.deleteChannel(ch);
    commands.deleteChannel(4);
    expect(live(doc).map((c) => c.ch)).toEqual([4]);
  });

  it("two people adding a channel at once both keep theirs; renaming and recolouring one at once both win", () => {
    const net = new Network(2);
    seedProject(net.peer(0).doc, P, net.now());
    net.flush();
    const a = net.peer(0).commands.addChannel("keys")!;
    const b = net.peer(1).commands.addChannel("hat")!;
    net.flush();
    net.peer(0).commands.renameChannel(a, "Lead");
    net.peer(1).commands.setChannelColor(a, 11);
    net.flush();
    const doc = net.peer(0).doc;
    expect(live(doc).map((c) => c.ch)).toEqual(expect.arrayContaining([a, b]));
    expect(live(doc).find((c) => c.ch === a)).toMatchObject({ name: "Lead", color: 11 });
    expect(canonicalJson(readProject(net.peer(1).doc))).toBe(canonicalJson(readProject(doc)));
  });

  it("server repair removes bad channel values and unknown keys", () => {
    const { doc } = withChannels();
    getChannels(doc).set("7000.inst", "theremin");
    getChannels(doc).set("3.name", "   ");
    getChannels(doc).set("3.col", 99);
    getChannels(doc).set("3.order", "first");
    getChannels(doc).set("3.colour", 1);
    const fixes = repairDoc(doc, NOW);
    expect(fixes.sort()).toEqual([
      "channels.3.col removed",
      "channels.3.colour removed",
      "channels.3.name removed",
      "channels.3.order removed",
      "channels.7000.inst removed",
    ]);
    expect(repairDoc(doc, NOW)).toEqual([]);
  });
});

describe("beat feel", () => {
  it("swing is a project setting: one edit, clamped, 0 stores nothing, undo restores", () => {
    const doc = new Y.Doc();
    seedProject(doc, "p1", NOW);
    const commands = createCommands(doc);
    const undo = createUndoManager(doc);
    commands.setSwing(140);
    expect(readProject(doc).swing).toBe(100);
    commands.setSwing(0);
    expect(getMeta(doc).has("swing")).toBe(false);
    undo.undo();
    expect(readProject(doc).swing).toBe(100);
    getMeta(doc).set("swing", -4);
    expect(repairDoc(doc, NOW)).toEqual(["swing clamped"]);
  });

  it("patterns can be 8 and 16 bars long, and notes can sit anywhere in them", () => {
    const doc = new Y.Doc();
    seedProject(doc, "p1", NOW);
    const commands = createCommands(doc);
    commands.setPatternLength("p1", 256);
    commands.addNote("p1", { ch: 4, tick: 255 * 240, len: 240, pitch: 60 });
    const p = readProject(doc).patterns[0]!;
    expect(p.lengthSteps).toBe(256);
    expect(p.notes.map((x) => x.note.tick)).toEqual([255 * 240]);
    expect(repairDoc(doc, NOW)).toEqual([]);
  });
});

describe("MIDI import", () => {
  it("each track becomes a Keys channel named after it, with its notes; the pattern grows to fit; undo bins it", () => {
    const doc = new Y.Doc();
    seedProject(doc, "p1", NOW);
    const commands = createCommands(doc);
    const undo = createUndoManager(doc);
    const made = commands.importTracks("p1", [
      { name: "Lead", notes: [{ tick: 0, len: 480, pitch: 72, vel: 90 }, { tick: 7680, len: 480, pitch: 74, vel: 90 }] },
      { name: "Bass", notes: [{ tick: 0, len: 960, pitch: 36, vel: 100 }] },
    ]);
    expect(made).toHaveLength(2);
    const p = readProject(doc);
    expect(made.map((ch) => p.channels.find((c) => c.ch === ch)).map((c) => [c!.name, c!.instrument])).toEqual([
      ["Lead", "keys"],
      ["Bass", "keys"],
    ]);
    expect(p.patterns[0]!.lengthSteps).toBe(64); // 8160 ticks fits in 4 bars
    expect(p.patterns[0]!.notes.map((n) => [n.note.ch, n.note.pitch])).toEqual(
      expect.arrayContaining([[made[0], 72], [made[0], 74], [made[1], 36]]),
    );
    expect(repairDoc(doc, NOW)).toEqual([]);
    // One undo step takes the whole import back: both channels (finding 22; each track used to be its own step).
    undo.undo();
    const after = readProject(doc);
    expect(made.map((ch) => after.channels.find((c) => c.ch === ch)?.deleted ?? null).every((d) => d !== null)).toBe(true);
  });

  it("a drum track gets a Sampler channel; an import past the channel limit is refused whole", () => {
    const doc = new Y.Doc();
    seedProject(doc, "p1", NOW);
    const commands = createCommands(doc);
    const [drums] = commands.importTracks("p1", [{ name: "Drums", drums: true, notes: [{ tick: 0, len: 240, pitch: 36, vel: 100 }] }]);
    expect(readProject(doc).channels.find((c) => c.ch === drums)!.instrument).toBe("sampler");
    const before = readProject(doc).channels.length;
    const many = Array.from({ length: 70 }, (_, i) => ({ name: `T${i}`, notes: [{ tick: 0, len: 240, pitch: 60, vel: 90 }] }));
    expect(commands.importTracks("p1", many)).toEqual([]);
    expect(readProject(doc).channels.length).toBe(before);
  });
});

describe("pattern clips that play once", () => {
  it("a longer clip repeats its pattern; with Play once the rest is silent; one edit, valid data", () => {
    const doc = new Y.Doc();
    seedProject(doc, "p1", NOW);
    const commands = createCommands(doc);
    commands.setSteps("p1", 0, [{ step: 0, on: true }]);
    const [id] = commands.addClips([{ pattern: "p1", track: 0, tick: 0, len: 3 * 3840 }]);
    const ticks = () => {
      const p = readProject(doc);
      return songProgram(p.clips, p.patterns).notes.map((n) => n.note.tick);
    };
    expect(ticks()).toEqual([0, 3840, 7680]);
    commands.updateClips([{ id: id!, patch: { once: true } }]);
    expect(readProject(doc).clips[0]!.clip).toMatchObject({ once: true });
    expect(ticks()).toEqual([0]);
    expect(repairDoc(doc, NOW)).toEqual([]);
    commands.updateClips([{ id: id!, patch: { once: false } }]);
    expect(readProject(doc).clips[0]!.clip).not.toHaveProperty("once");
    expect(ticks()).toEqual([0, 3840, 7680]);
  });
});
