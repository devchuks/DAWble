/**
 * Pinned outcomes: what each race must resolve to, not just "both peers agree".
 * See docs/07-testing.md (pinned-outcome tests).
 */
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { Network } from "./test/network";
import { canonicalJson, getMeta, getPattern, purgeBin, readProject, seedProject, SERVER } from "./doc";
import { BIN_MS, stepKey } from "./schema";

const PATTERN = "pat-1";

function twoPeers() {
  const net = new Network(2);
  seedProject(net.peer(0).doc, PATTERN, net.now());
  net.flush();
  return net;
}

const project = (net: Network, i: number) => readProject(net.peer(i).doc);
const pattern = (net: Network, i: number, id = PATTERN) => {
  const p = project(net, i).patterns.find((x) => x.id === id);
  if (!p) throw new Error(`pattern ${id} missing on peer ${i}`);
  return p;
};
const expectConverged = (net: Network) =>
  expect(canonicalJson(project(net, 1))).toBe(canonicalJson(project(net, 0)));

describe("conflict outcomes", () => {
  it("1: concurrent BPM changes resolve to the higher clientID on both peers", () => {
    const net = twoPeers();
    net.peer(0).commands.setBpm(100);
    net.peer(1).commands.setBpm(130);
    net.flush();
    expectConverged(net);
    expect(project(net, 0).bpm).toBe(130);
  });

  it("2: both turning on the same step creates exactly one note", () => {
    const net = twoPeers();
    net.peer(0).commands.toggleStep(PATTERN, 0, 4);
    net.peer(1).commands.toggleStep(PATTERN, 0, 4);
    net.flush();
    expectConverged(net);
    const notes = pattern(net, 0).notes;
    expect(notes).toHaveLength(1);
    expect(notes[0]!.id).toBe(stepKey(0, 960));
  });

  it("3: toggle-off racing a move keeps the note at its new position", () => {
    const net = twoPeers();
    net.peer(0).commands.toggleStep(PATTERN, 2, 0);
    net.flush();
    const id = stepKey(2, 0);
    net.peer(0).commands.toggleStep(PATTERN, 2, 0); // off
    net.peer(1).commands.updateNotes(PATTERN, [{ id, patch: { tick: 480 } }]); // move
    net.flush();
    expectConverged(net);
    const notes = pattern(net, 0).notes;
    expect(notes).toHaveLength(1);
    // Moved off its step, the note has a key of its own (finding 36).
    expect(notes[0]).toMatchObject({ id: `${id}m1`, note: { tick: 480 } });
  });

  it("4: re-toggling a step whose note was moved away adds a note there; the moved note stays (no teleport)", () => {
    const net = twoPeers();
    const c = net.peer(0).commands;
    c.toggleStep(PATTERN, 0, 0);
    expect(c.updateNotes(PATTERN, [{ id: stepKey(0, 0), patch: { tick: 480 } }])).toEqual(new Map([[stepKey(0, 0), `${stepKey(0, 0)}m1`]]));
    expect(c.toggleStep(PATTERN, 0, 0)).toBe(true);
    const notes = pattern(net, 0).notes;
    expect(notes).toHaveLength(2);
    expect(notes.find((n) => n.id === `${stepKey(0, 0)}m1`)?.note.tick).toBe(480);
    expect(notes.find((n) => n.id === stepKey(0, 0))?.note.tick).toBe(0);
  });

  it("4b (finding 36): an offline move of a step note and a partner re-toggling that step both survive", () => {
    const net = twoPeers();
    net.peer(0).commands.toggleStep(PATTERN, 0, 0);
    net.flush();
    // Offline at once: one moves the step note away; the other turns the step off and on again.
    net.peer(0).commands.updateNotes(PATTERN, [{ id: stepKey(0, 0), patch: { tick: 480 } }]);
    net.peer(1).commands.toggleStep(PATTERN, 0, 0);
    net.peer(1).commands.toggleStep(PATTERN, 0, 0);
    net.flush();
    expectConverged(net);
    expect(pattern(net, 0).notes.map((n) => n.note.tick).sort((a, b) => a - b)).toEqual([0, 480]);
  });

  it("4c: two people moving the same step note at once end up with one note, as for any note", () => {
    const net = twoPeers();
    net.peer(0).commands.toggleStep(PATTERN, 0, 0);
    net.flush();
    net.peer(0).commands.updateNotes(PATTERN, [{ id: stepKey(0, 0), patch: { tick: 480 } }]);
    net.peer(1).commands.updateNotes(PATTERN, [{ id: stepKey(0, 0), patch: { tick: 720 } }]);
    net.flush();
    expectConverged(net);
    expect(pattern(net, 0).notes).toHaveLength(1);
  });

  it("5: deleting a pattern while the partner adds a note keeps the note in the binned pattern", () => {
    const net = twoPeers();
    net.peer(0).commands.deletePattern(PATTERN);
    net.peer(1).commands.addNote(PATTERN, { ch: 4, tick: 0, len: 960, pitch: 64 });
    net.flush();
    expectConverged(net);
    const p = pattern(net, 0);
    expect(p.deleted).not.toBeNull();
    expect(p.notes).toHaveLength(1);
  });

  it("6: restoring from the bin brings the pattern back exactly", () => {
    const net = twoPeers();
    const c = net.peer(0).commands;
    c.toggleStep(PATTERN, 1, 4);
    c.renamePattern(PATTERN, "Drums");
    const before = pattern(net, 0);
    c.deletePattern(PATTERN);
    c.restorePattern(PATTERN);
    net.flush();
    expectConverged(net);
    expect(pattern(net, 1)).toEqual(before);
  });

  it("7: undo never overwrites the partner's newer write, and Ctrl+Z moves on to my earlier step", () => {
    const net = twoPeers();
    const a = net.peer(0);
    a.commands.toggleStep(PATTERN, 0, 0); // my step 1
    a.commands.setBpm(100); // my step 2
    net.flush();
    net.peer(1).commands.setBpm(130); // partner's newer write
    net.flush();
    a.undo.undo(); // step 2 is blocked for bpm, so this undoes step 1
    net.flush();
    expectConverged(net);
    expect(project(net, 0).bpm).toBe(130);
    expect(pattern(net, 0).notes).toHaveLength(0);
  });

  it("8: undoing 'add note' after the partner edited it leaves the partner's version", () => {
    const net = twoPeers();
    const id = net.peer(0).commands.addNote(PATTERN, { ch: 4, tick: 0, len: 240, pitch: 60 })!;
    net.flush();
    net.peer(1).commands.updateNotes(PATTERN, [{ id, patch: { pitch: 67 } }]);
    net.flush();
    net.peer(0).undo.undo();
    net.flush();
    expectConverged(net);
    expect(pattern(net, 0).notes).toEqual([{ id, note: expect.objectContaining({ pitch: 67 }) }]);
  });

  it("9: server and seeding edits are never on anyone's undo stack", () => {
    const net = twoPeers();
    expect(net.peer(0).undo.undoDepth).toBe(0);
    net.peer(0).commands.deletePattern(PATTERN);
    net.flush();
    const undoDepth = net.peer(0).undo.undoDepth;
    net.advanceClock(BIN_MS + 1);
    purgeBin(net.peer(1).doc, net.now(), SERVER);
    expect(net.peer(1).undo.undoDepth).toBe(0);
    net.flush();
    expect(net.peer(0).undo.undoDepth).toBe(undoDepth);
    expect(project(net, 0).patterns).toHaveLength(0);
  });

  it("10: shortening a pattern hides notes but lengthening brings them back", () => {
    const net = twoPeers();
    const c = net.peer(0).commands;
    c.setPatternLength(PATTERN, 64);
    c.toggleStep(PATTERN, 0, 40);
    c.setPatternLength(PATTERN, 16);
    expect(pattern(net, 0).notes).toHaveLength(1);
    c.setPatternLength(PATTERN, 64);
    expect(pattern(net, 0).notes[0]!.note.tick).toBe(40 * 240);
  });

  it("offline edits on both sides merge when the connection returns", () => {
    const net = twoPeers();
    net.disconnect(1);
    net.peer(0).commands.toggleStep(PATTERN, 0, 0);
    net.peer(1).commands.toggleStep(PATTERN, 1, 4);
    net.peer(1).commands.createPattern("Hook");
    net.flush();
    net.reconnect(1);
    net.flush();
    expectConverged(net);
    expect(pattern(net, 0).notes).toHaveLength(2);
    expect(project(net, 0).patterns).toHaveLength(2);
  });

  it("the bin purge only removes patterns older than 30 days", () => {
    const net = twoPeers();
    const keep = net.peer(0).commands.createPattern("Keep");
    net.peer(0).commands.deletePattern(PATTERN);
    net.advanceClock(BIN_MS - 1000);
    expect(purgeBin(net.peer(0).doc, net.now())).toEqual([]);
    net.advanceClock(2000);
    expect(purgeBin(net.peer(0).doc, net.now())).toEqual([PATTERN]);
    expect(project(net, 0).patterns.map((p) => p.id)).toEqual([keep]);
  });

  it("undo never empties a value: undoing a winning concurrent edit restores what I saw", () => {
    const net = twoPeers();
    const id = net.peer(0).commands.addNote(PATTERN, { ch: 4, tick: 0, len: 240, pitch: 60 })!;
    net.flush();
    // Peer 1 has the higher clientID, so its concurrent writes win.
    net.peer(0).commands.updateNotes(PATTERN, [{ id, patch: { pitch: 62 } }]);
    net.peer(1).commands.updateNotes(PATTERN, [{ id, patch: { pitch: 67 } }]);
    net.peer(0).commands.setPatternLength(PATTERN, 64);
    net.peer(1).commands.setPatternLength(PATTERN, 32);
    net.flush();
    expect(pattern(net, 0).notes[0]!.note.pitch).toBe(67);
    net.peer(1).undo.undo();
    net.peer(1).undo.undo();
    net.flush();
    expectConverged(net);
    const p = pattern(net, 0);
    expect(p.lengthSteps).toBe(16);
    expect(p.notes).toEqual([{ id, note: expect.objectContaining({ pitch: 60 }) }]);
  });

  it("redo reapplies my step unless my partner has changed it since", () => {
    const net = twoPeers();
    const a = net.peer(0);
    a.commands.setBpm(100);
    a.commands.setBpm(110);
    a.undo.undo();
    expect(project(net, 0).bpm).toBe(100);
    a.undo.redo();
    expect(project(net, 0).bpm).toBe(110);
    a.undo.undo();
    net.flush();
    net.peer(1).commands.setBpm(150);
    net.flush();
    expect(a.undo.redo()).toBeNull();
    expect(project(net, 0).bpm).toBe(150);
  });

  it("undoing 'new pattern' moves it to the bin; redo restores it", () => {
    const net = twoPeers();
    const a = net.peer(0);
    const id = a.commands.createPattern("Hook")!;
    a.undo.undo();
    expect(pattern(net, 0, id).deleted).not.toBeNull();
    a.undo.redo();
    expect(pattern(net, 0, id).deleted).toBeNull();
  });

  it("a new edit clears the redo stack, and undo/redo writes are not new steps", () => {
    const net = twoPeers();
    const a = net.peer(0);
    a.commands.setBpm(100);
    a.undo.undo();
    expect(a.undo.redoDepth).toBe(1);
    expect(a.undo.undoDepth).toBe(0);
    a.commands.setBpm(90);
    expect(a.undo.redoDepth).toBe(0);
    expect(a.undo.undoDepth).toBe(1);
  });

  it("undo reports what it undid, for the message", () => {
    const net = twoPeers();
    const a = net.peer(0);
    a.commands.setSteps(PATTERN, 0, [0, 4, 8].map((step) => ({ step, on: true })));
    expect(a.undo.undo()).toMatchObject({ label: "Add 3 steps", patternId: PATTERN });
  });

  it("a paint gesture across several steps is one edit and one undo step", () => {
    const net = twoPeers();
    const a = net.peer(0);
    const steps = [0, 1, 2, 3].map((step) => ({ step, on: true }));
    a.commands.setSteps(PATTERN, 2, steps);
    expect(pattern(net, 0).notes).toHaveLength(4);
    expect(a.undo.undoDepth).toBe(1);
    a.undo.undo();
    expect(pattern(net, 0).notes).toHaveLength(0);
  });

  it("duplicating a pattern copies name, length and notes into a new pattern", () => {
    const net = twoPeers();
    const c = net.peer(0).commands;
    c.setPatternLength(PATTERN, 32);
    c.setSteps(PATTERN, 0, [{ step: 0, on: true }, { step: 20, on: true }]);
    const copyId = c.duplicatePattern(PATTERN)!;
    net.flush();
    expectConverged(net);
    const copy = pattern(net, 1, copyId);
    expect(copy.name).toBe("Pattern 1 copy");
    expect(copy.lengthSteps).toBe(32);
    expect(copy.notes.map((n) => n.note)).toEqual(pattern(net, 1).notes.map((n) => n.note));
  });

  // A value can be briefly missing on one peer while an update it depends on is still on its
  // way (found by the fuzz test). These simulate that gap by removing the field directly.
  const patternMap = (net: Network, id = PATTERN) => getPattern(net.peer(0).doc, id)!;

  it("duplicating a pattern whose length is briefly missing still writes a valid length", () => {
    const net = twoPeers();
    patternMap(net).delete("lengthSteps");
    const copyId = net.peer(0).commands.duplicatePattern(PATTERN)!;
    expect(patternMap(net, copyId).get("lengthSteps")).toBe(16);
  });

  it("undo never deletes a pattern setting that was briefly missing when you edited it", () => {
    const net = twoPeers();
    patternMap(net).delete("lengthSteps");
    net.peer(0).commands.setPatternLength(PATTERN, 32);
    net.peer(0).undo.undo();
    expect(patternMap(net).get("lengthSteps")).toBe(32);
  });

  it("writes nothing when a command changes nothing", () => {
    const net = twoPeers();
    const doc = net.peer(0).doc;
    let updates = 0;
    doc.on("update", () => updates++);
    net.peer(0).commands.setBpm(getMeta(doc).get("bpm") as number);
    net.peer(0).commands.renamePattern(PATTERN, "Pattern 1");
    net.peer(0).commands.updateNotes(PATTERN, [{ id: "missing", patch: { tick: 0 } }]);
    expect(updates).toBe(0);
  });
});

describe("two people splitting the same pattern at once (finding 41)", () => {
  it("end up with one set of slices and clips, not two", async () => {
    const { createCommands } = await import("./commands");
    const { readProject, seedProject } = await import("./doc");
    const a = new Y.Doc();
    seedProject(a, "p1", 1_800_000_000_000);
    const ca = createCommands(a);
    ca.setSteps("p1", 0, [{ step: 0, on: true }]);
    ca.setSteps("p1", 1, [{ step: 2, on: true }]);
    ca.addClips([{ pattern: "p1", track: 0, tick: 0, len: 3840 }]);
    const b = new Y.Doc();
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    // Both split before hearing of the other's split.
    ca.splitPatternByChannel("p1");
    createCommands(b).splitPatternByChannel("p1");
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    const live = readProject(a).patterns.filter((p) => p.deleted === null);
    expect(live).toHaveLength(2);
    expect(readProject(a).clips).toHaveLength(2);
    expect(readProject(b).patterns.filter((p) => p.deleted === null).map((p) => p.id).sort()).toEqual(live.map((p) => p.id).sort());
  });
});
