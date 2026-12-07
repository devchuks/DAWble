/**
 * Reference rules (docs/03-data-model.md#references): what happens to things that point at
 * something else (a note at its channel, a clip at its pattern) when the target is gone.
 * - Normal use never leaves a broken reference: channels and patterns are binned, not erased,
 *   including by undo, so a partner's notes and clips stay valid.
 * - The server repair enforces the rules for anything else (old data, a faulty client), after
 *   every field fix, until nothing changes.
 */
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createCommands } from "./commands";
import { createUndoManager } from "./undo";
import { getChannels, getClips, getNotes, getPattern, getPatterns, readProject, seedProject } from "./doc";
import { repairDoc } from "./repair";
import { channelKey } from "./schema";
import { makeNote } from "./sanitize";
import { Network } from "./test/network";
import { REFERENCE_RULES } from "./model";

const P = "p1";
const NOW = 1_800_000_000_000;

function seeded() {
  const doc = new Y.Doc();
  seedProject(doc, P, NOW);
  return { doc, commands: createCommands(doc, { now: () => NOW }), undo: createUndoManager(doc, () => NOW) };
}

const channelOf = (doc: Y.Doc, ch: number) => readProject(doc).channels.find((c) => c.ch === ch);
const notesIn = (doc: Y.Doc, id = P) => readProject(doc).patterns.find((p) => p.id === id)!.notes.map((n) => n.note);
/** Stores a note directly, as old data or a faulty client would. */
const rawNote = (doc: Y.Doc, id: string, ch: number) =>
  getNotes(getPattern(doc, P)!)!.set(id, makeNote({ ch, tick: 0, len: 240, pitch: 60 }));

describe("undoing Add channel", () => {
  it("bins the channel instead of erasing it; redo brings it back", () => {
    const { doc, commands, undo } = seeded();
    const ch = commands.addChannel("keys")!;
    undo.undo();
    expect(channelOf(doc, ch)).toMatchObject({ name: "Keys", instrument: "keys" });
    expect(channelOf(doc, ch)!.deleted).not.toBeNull();
    undo.redo();
    expect(channelOf(doc, ch)!.deleted).toBeNull();
    expect(repairDoc(doc, NOW)).toEqual([]);
  });

  it("keeps a partner's notes on that channel; they come back with it", () => {
    const net = new Network(2);
    seedProject(net.peer(0).doc, P, net.now());
    net.flush();
    const [a, b] = [net.peer(0), net.peer(1)];
    const ch = a.commands.addChannel("keys")!;
    net.flush();
    b.commands.addNote(P, { ch, tick: 0, len: 240, pitch: 60 });
    net.flush();
    a.undo.undo();
    net.flush();
    for (const peer of [a, b]) {
      expect(channelOf(peer.doc, ch)!.deleted).not.toBeNull();
      expect(notesIn(peer.doc)).toHaveLength(1);
    }
    // The server finds nothing broken, so it removes nothing.
    expect(repairDoc(b.doc, NOW)).toEqual([]);
    b.commands.restoreChannel(ch);
    net.flush();
    expect(channelOf(a.doc, ch)!.deleted).toBeNull();
    expect(notesIn(a.doc)).toEqual([expect.objectContaining({ ch })]);
  });

  it("is skipped when the partner has since deleted every other channel (one always stays)", () => {
    const net = new Network(2);
    seedProject(net.peer(0).doc, P, net.now(), { template: false });
    net.flush();
    const [a, b] = [net.peer(0), net.peer(1)];
    const ch = a.commands.addChannel("keys")!;
    net.flush();
    for (const builtin of [0, 1, 2, 3, 4]) b.commands.deleteChannel(builtin);
    net.flush();
    expect(a.undo.undo()).toBeNull();
    expect(channelOf(a.doc, ch)!.deleted).toBeNull();
  });
});

describe("server repair: references", () => {
  it("removes a note whose channel doesn't exist (mandatory reference)", () => {
    const { doc } = seeded();
    rawNote(doc, "orphan", 5000);
    expect(repairDoc(doc, NOW)).toEqual(["note p1/orphan removed: channel 5000 doesn't exist"]);
    expect(notesIn(doc)).toEqual([]);
  });

  it("keeps notes on a binned channel and on built-in channels with nothing stored", () => {
    const { doc, commands } = seeded();
    const ch = commands.addChannel("hat")!;
    commands.addNote(P, { ch, tick: 0, len: 240, pitch: 60 });
    commands.deleteChannel(ch);
    commands.addNote(P, { ch: 4, tick: 0, len: 240, pitch: 60 });
    expect(getChannels(doc).has(channelKey(4, "inst"))).toBe(false);
    expect(repairDoc(doc, NOW)).toEqual([]);
    expect(notesIn(doc)).toHaveLength(2);
  });

  it("checks notes in binned patterns too, since they can be restored", () => {
    const { doc, commands } = seeded();
    rawNote(doc, "orphan", 5000);
    commands.createPattern("B");
    commands.deletePattern(P);
    expect(repairDoc(doc, NOW)).toContain("note p1/orphan removed: channel 5000 doesn't exist");
  });

  it("removes a clip whose pattern doesn't exist; keeps one whose pattern is binned", () => {
    const { doc, commands } = seeded();
    const [kept] = commands.addClips([{ pattern: P, track: 0, tick: 0, len: 3840 }]);
    commands.createPattern("B");
    commands.deletePattern(P);
    getClips(doc).set("orphan", { pattern: "gone", track: 1, tick: 0, len: 3840 });
    expect(repairDoc(doc, NOW)).toEqual(["clip orphan removed: pattern gone doesn't exist"]);
    expect([...getClips(doc).keys()]).toEqual([kept]);
  });

  it("applies the rules after every field fix: a channel removed by repair takes its notes with it", () => {
    const { doc, commands } = seeded();
    const ch = commands.addChannel("keys")!;
    commands.addNote(P, { ch, tick: 0, len: 240, pitch: 60 });
    // A faulty client writes an instrument that doesn't exist: repair removes the key, so the
    // channel stops existing. Patterns are repaired before channels, so a rule checked inside
    // the patterns repair would miss this.
    getChannels(doc).set(channelKey(ch, "inst"), "theremin");
    const fixes = repairDoc(doc, NOW);
    expect(fixes).toContain(`channels.${ch}.inst removed`);
    expect(fixes.some((f) => f.includes("channel " + ch + " doesn't exist"))).toBe(true);
    expect(notesIn(doc)).toEqual([]);
    expect(repairDoc(doc, NOW)).toEqual([]);
  });

  it("a removed pattern takes its clips with it in the same repair", () => {
    const { doc, commands } = seeded();
    commands.createPattern("B");
    const b = readProject(doc).patterns.find((p) => p.name === "B")!.id;
    commands.addClips([{ pattern: b, track: 0, tick: 0, len: 3840 }]);
    // A pattern stored as a plain value is not a pattern: repair removes it, then its clip.
    getPatterns(doc).set(b, "not a pattern");
    repairDoc(doc, NOW);
    expect(getClips(doc).size).toBe(0);
    expect(repairDoc(doc, NOW)).toEqual([]);
  });
});

describe("reference rules table", () => {
  it("lists every reference with its kind", () => {
    expect(REFERENCE_RULES.map((r) => [r.from, r.to, r.kind])).toEqual([
      ["notes.ch", "channels", "mandatory"],
      ["clips.pattern", "patterns", "mandatory"],
      ["clips.channel", "channels", "mandatory"],
      ["clips.sample", "samples", "mandatory"],
      ["clips.auto", "channels", "mandatory"],
      ["channels.smp", "samples", "optional"],
    ]);
  });
});
