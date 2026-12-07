/**
 * The model registry is the one list of shared roots (docs/03-data-model.md#model-tables). These
 * tests fail if something stores data in a root the registry doesn't know, which the server
 * repair would otherwise silently empty.
 */
import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { createCommands } from "../commands";
import { getChannels, getMeta, getSamples, readProject, seedProject } from "../doc";
import { BIN_MS, MAX_STORED_CHANNELS, SCHEMA_VERSION, channelKey } from "../schema";
import { createUndoManager } from "../undo";
import { repairDoc } from "../repair";
import { ROOT_NAMES, ROOT_SPECS } from ".";
import { cleanText, isValidValue, readNumber, repairValue } from "./fields";

describe("model registry", () => {
  it("every root the commands write to is in the registry", () => {
    const doc = new Y.Doc();
    seedProject(doc, "p1", 1);
    const c = createCommands(doc, { now: () => 1 });
    // One of every kind of edit.
    c.setBpm(128);
    c.setProjectName("New Project");
    expect(readProject(doc).projectName).toBe("New Project");
    c.setKey({ root: 9, scale: "minor" });
    const ch = c.addChannel("keys")!;
    c.renameChannel(ch, "Lead");
    c.setSteps("p1", ch, [{ step: 0, on: true }]);
    c.addNote("p1", { ch: 4, tick: 0, len: 240, pitch: 60, mute: true });
    c.addClips([{ pattern: "p1", track: 0, tick: 0, len: 3840 }]);
    c.renameTrack(0, "Drums");
    c.setChannel(0, { vol: 80, cut: 1 });
    c.createPattern("B");
    for (const name of doc.share.keys()) expect(ROOT_NAMES, `root "${name}" is not in shared/model`).toContain(name);
    expect(repairDoc(doc, 1)).toEqual([]);
  });

  it("each snapshot field comes from exactly one root", () => {
    const doc = new Y.Doc();
    seedProject(doc, "p1", 1);
    const owners = new Map<string, string>();
    for (const root of ROOT_SPECS)
      for (const key of Object.keys(root.read(doc.getMap(root.name), undefined, "all"))) {
        expect(owners.has(key), `${key} is read by both ${owners.get(key)} and ${root.name}`).toBe(false);
        owners.set(key, root.name);
      }
    expect([...owners.keys()].sort()).toEqual(Object.keys(readProject(doc)).sort());
  });

  it("only patterns is a nested root (undo has its own handling for it)", () => {
    expect(ROOT_SPECS.filter((r) => r.observe === "deep").map((r) => r.name)).toEqual(["patterns"]);
  });
});

describe("a project saved by a newer version", () => {
  it("is read-only: commands and undo write nothing, and the undo steps are kept", () => {
    const doc = new Y.Doc();
    seedProject(doc, "p1", 1);
    const c = createCommands(doc, { now: () => 1 });
    const undo = createUndoManager(doc, () => 1);
    c.setBpm(128);
    expect(undo.undoDepth).toBe(1);
    // A newer client (or server) bumps the version, from outside this client.
    doc.transact(() => getMeta(doc).set("schemaVersion", SCHEMA_VERSION + 1));
    const before = Y.encodeStateVector(doc);
    c.setBpm(90);
    c.addNote("p1", { ch: 0, tick: 0, len: 240, pitch: 60 });
    c.createPattern("B");
    expect(undo.undo()).toBeNull();
    expect(Y.encodeStateVector(doc)).toEqual(before);
    expect(readProject(doc).bpm).toBe(128);
    expect(undo.undoDepth).toBe(1);
  });

  it("the same version edits as usual", () => {
    const doc = new Y.Doc();
    seedProject(doc, "p1", 1);
    createCommands(doc).setBpm(90);
    expect(readProject(doc).bpm).toBe(90);
  });
});

describe("field rules", () => {
  const vol = { type: "int", min: 0, max: 125, def: 100 } as const;
  const bpm = { type: "real", min: 40, max: 240, def: 120, step: 0.01 } as const;
  const name = { type: "text", max: 8 } as const;

  it("numbers are clamped and rounded; unusable values give the default", () => {
    expect(readNumber(vol, 300)).toBe(125);
    expect(readNumber(vol, 50.6)).toBe(51);
    expect(readNumber(vol, "x")).toBe(100);
    expect(readNumber(bpm, 120.0749)).toBe(120.07);
    expect(isValidValue(bpm, 120.07)).toBe(true);
    expect(isValidValue(vol, 50.5)).toBe(false);
  });

  it("text is cleaned; empty text is not a value", () => {
    expect(cleanText("  a\u0007b   c  ", 8)).toBe("ab c");
    expect(isValidValue(name, "ab c")).toBe(true);
    expect(isValidValue(name, " ab")).toBe(false);
    expect(repairValue(name, "  ok  ")).toEqual({ action: "set", value: "ok" });
    expect(repairValue(name, "   ")).toEqual({ action: "delete" });
  });

  it("repair clamps numbers unless told to delete; bad choices and times are deleted", () => {
    expect(repairValue(vol, 999)).toEqual({ action: "set", value: 125 });
    expect(repairValue({ ...vol, bad: "delete" }, 999)).toEqual({ action: "delete" });
    expect(repairValue({ type: "choice", options: ["a"] }, "b")).toEqual({ action: "delete" });
    expect(repairValue({ type: "time" }, -1)).toEqual({ action: "delete" });
    expect(repairValue(vol, 80)).toEqual({ action: "keep" });
  });
});

describe("repair limits", () => {
  it("keeps referenced channels and chooses the same spare channels in either insertion order", () => {
    const ids = Array.from({ length: 300 }, (_, i) => 1000 + i);
    const repair = (order: readonly number[]) => {
      const doc = new Y.Doc();
      seedProject(doc, "p1", 1);
      const channels = getChannels(doc);
      for (const id of order) channels.set(channelKey(id, "inst"), "keys");
      const oldChannel = 1299;
      const commands = createCommands(doc);
      commands.addNote("p1", { ch: oldChannel, tick: 0, len: 240, pitch: 60 });
      channels.set(channelKey(oldChannel, "del"), 1);
      channels.set(channelKey(1000, "del"), 1);
      repairDoc(doc, BIN_MS + 2);
      const snap = readProject(doc);
      expect(snap.patterns[0]?.notes[0]?.note.ch).toBe(oldChannel);
      expect(snap.channels).toHaveLength(MAX_STORED_CHANNELS);
      expect(snap.channels.some((c) => c.ch === 1000)).toBe(false);
      for (const channel of snap.channels.slice(5, -1)) channels.set(channelKey(channel.ch, "del"), BIN_MS + 2);
      const onLimit = vi.fn();
      expect(createCommands(doc, { onLimit }).addChannel("keys")).toBeNull();
      expect(onLimit).toHaveBeenCalledWith(expect.stringContaining("stored channels"));
      return snap.channels.map((c) => c.ch);
    };
    expect(repair(ids)).toEqual(repair([...ids].reverse()));
  });

  it("removes non-finite sample metadata and settles after one repair", () => {
    const doc = new Y.Doc();
    seedProject(doc, "p1", 1);
    getSamples(doc).set("a".repeat(64), { name: "Invalid", bytes: NaN, ms: 500 });
    getSamples(doc).set("b".repeat(64), { name: "Invalid", bytes: 100, ms: Infinity });
    expect(readProject(doc).samples).toEqual([]);
    expect(repairDoc(doc, 1)).toHaveLength(2);
    expect(repairDoc(doc, 1)).toEqual([]);
  });
});
