import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createCommands } from "./commands";
import { createUndoManager, MAX_UNDO_CHANGES } from "./undo";
import { readProject, seedProject } from "./doc";

describe("undo history size (cross-check finding 36)", () => {
  it("keeps at most MAX_UNDO_CHANGES changes: big edits push the oldest steps out, the newest stays", () => {
    const doc = new Y.Doc();
    seedProject(doc, "p1", 0, { template: false });
    let n = 0;
    const commands = createCommands(doc, { newId: () => `id${n++}`, now: () => 0 });
    const undo = createUndoManager(doc, () => 0);
    const ids = commands.addNotes("p1", Array.from({ length: 4000 }, (_, i) => ({ ch: 0, tick: i, len: 1, pitch: 60 })));
    // Thirty moves of 4,000 notes: 120,000 changes, more than the history keeps.
    for (let step = 1; step <= 30; step++) commands.updateNotes("p1", ids.map((id, i) => ({ id, patch: { tick: i + step } })), "Move");
    expect(undo.undoDepth).toBeLessThanOrEqual(Math.floor(MAX_UNDO_CHANGES / 4000));
    expect(undo.undoDepth).toBeGreaterThan(10);
    // The newest is undone first, as always.
    undo.undo();
    expect(readProject(doc).patterns[0]!.notes.find((x) => x.id === ids[0])!.note.tick).toBe(29);
  });
});
