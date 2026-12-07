import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { repairDoc } from "./repair";
import { getMeta, getPattern, getPatterns, readProject, seedProject } from "./doc";
import { createCommands } from "./commands";
import { MAX_NOTES_PER_PATTERN } from "./schema";
import { isValidNote } from "./sanitize";

const NOW = 1_800_000_000_000;

function seeded() {
  const doc = new Y.Doc();
  seedProject(doc, "p1", NOW);
  return doc;
}

describe("server repair", () => {
  it("leaves a project saved by a newer version alone, and never lowers its version (rollback, finding 35)", () => {
    const doc = seeded();
    getMeta(doc).set("schemaVersion", 99);
    getMeta(doc).set("futureSetting", 3);
    getPattern(doc, "p1")!.set("futureField", "kept");
    expect(repairDoc(doc, NOW)).toEqual([]);
    expect(getMeta(doc).get("schemaVersion")).toBe(99);
    expect(getMeta(doc).get("futureSetting")).toBe(3);
    expect(getPattern(doc, "p1")!.get("futureField")).toBe("kept");
  });

  it("a valid project produces no writes", () => {
    const doc = seeded();
    createCommands(doc).setSteps("p1", 0, [0, 4, 8].map((step) => ({ step, on: true })));
    let updates = 0;
    doc.on("update", () => updates++);
    expect(repairDoc(doc, NOW)).toEqual([]);
    expect(updates).toBe(0);
  });

  it("clamps BPM and removes unknown fields and roots", () => {
    const doc = seeded();
    getMeta(doc).set("bpm", 9000);
    getMeta(doc).set("hacked", true);
    doc.getMap("junk").set("x", "y".repeat(1000));
    getPattern(doc, "p1")!.set("extra", 1);
    repairDoc(doc, NOW);
    expect(getMeta(doc).get("bpm")).toBe(240);
    expect(getMeta(doc).has("hacked")).toBe(false);
    expect(doc.getMap("junk").size).toBe(0);
    expect(getPattern(doc, "p1")!.has("extra")).toBe(false);
  });

  it("clears an unknown root that arrives from the network (not yet a Y.Map or Y.Array)", () => {
    // Someone else's document writes a root named "junk", keyed and as a list.
    const other = new Y.Doc();
    other.getMap("junk").set("x", "y".repeat(5000));
    other.getArray("junk2").push(["z".repeat(5000)]);
    const doc = seeded();
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(other));
    expect(doc.share.get("junk")?.constructor).toBe(Y.AbstractType); // arrived untyped
    const fixes = repairDoc(doc, NOW);
    expect(fixes).toEqual(expect.arrayContaining(['cleared unknown root "junk"', 'cleared unknown root "junk2"']));
    // Whatever reads it later sees nothing.
    const copy = new Y.Doc();
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
    expect(copy.getMap("junk").size).toBe(0);
    expect(copy.getArray("junk2").length).toBe(0);
    expect(repairDoc(doc, NOW)).toEqual([]); // and it stays clean
  });

  it("clamps fixable notes and deletes unfixable ones", () => {
    const doc = seeded();
    const notes = getPattern(doc, "p1")!.get("notes") as Y.Map<unknown>;
    notes.set("a", { ch: 4, tick: 10.5, len: 240, pitch: 300, vel: 100 });
    notes.set("b", { ch: -1, tick: 0, len: 1, pitch: 60, vel: 100 });
    notes.set("c", "<script>");
    repairDoc(doc, NOW);
    expect([...notes.keys()]).toEqual(["a"]);
    expect(isValidNote(notes.get("a"))).toBe(true);
    expect(notes.get("a")).toMatchObject({ tick: 11, pitch: 127 });
  });

  it("fixes broken pattern fields and future bin timestamps", () => {
    const doc = seeded();
    const p = getPattern(doc, "p1")!;
    p.set("name", "");
    p.set("lengthSteps", 17);
    p.set("deleted", NOW + 86_400_000);
    getPatterns(doc).set("bad", "not a pattern");
    repairDoc(doc, NOW);
    const snap = readProject(doc).patterns;
    expect(snap).toHaveLength(1);
    expect(snap[0]).toMatchObject({ name: "Pattern", lengthSteps: 16, deleted: NOW });
  });

  it("enforces the per-pattern note limit, keeping the earliest notes", () => {
    const doc = seeded();
    const notes = getPattern(doc, "p1")!.get("notes") as Y.Map<unknown>;
    doc.transact(() => {
      for (let i = 0; i < MAX_NOTES_PER_PATTERN + 10; i++)
        notes.set(`n${i}`, { ch: 4, tick: i % 15000, len: 1, pitch: 60, vel: 100 });
    });
    repairDoc(doc, NOW);
    expect(notes.size).toBe(MAX_NOTES_PER_PATTERN);
  });
});
