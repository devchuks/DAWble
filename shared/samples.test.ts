/**
 * The project's sample list and sampler channels (docs/03-data-model.md#samples).
 */
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createCommands } from "./commands";
import { createUndoManager } from "./undo";
import { getChannels, getSamples, readProject, seedProject } from "./doc";
import { repairDoc } from "./repair";
import { Network } from "./test/network";

const NOW = 1_800_000_000_000;
const A = "a".repeat(64);
const B = "b".repeat(64);
const kick = { id: A, info: { name: "Kick 03.wav", bytes: 12000, ms: 420 } };
const loop = { id: B, info: { name: "drum break 140.wav", bytes: 900000, ms: 6857 } };

function seeded() {
  const doc = new Y.Doc();
  seedProject(doc, "p1", NOW);
  return { doc, commands: createCommands(doc, { now: () => NOW }), undo: createUndoManager(doc, () => NOW) };
}
const channel = (doc: Y.Doc, ch: number) => readProject(doc).channels.find((c) => c.ch === ch)!;

describe("sampler channels", () => {
  it("loading a sample onto a channel makes it a Sampler named after the file: one undo step", () => {
    const { doc, commands, undo } = seeded();
    commands.setChannelSample(0, kick);
    expect(channel(doc, 0)).toMatchObject({ instrument: "sampler", sample: A, name: "Kick 03" });
    expect(readProject(doc).samples).toEqual([kick]);
    undo.undo();
    expect(channel(doc, 0)).toMatchObject({ instrument: "kick", sample: null, name: "Kick" });
    // The sample stays in the project's list: a partner may already use it.
    expect(readProject(doc).samples).toEqual([kick]);
  });

  it("a new Sampler channel for a dropped file: named after it, at the end, one undo step", () => {
    const { doc, commands, undo } = seeded();
    const ch = commands.addSamplerChannel(loop)!;
    expect(channel(doc, ch)).toMatchObject({ instrument: "sampler", sample: B, name: "drum break 140", deleted: null });
    undo.undo();
    expect(channel(doc, ch).deleted).not.toBeNull();
  });

  it("a bad sample id or info is refused", () => {
    const { doc, commands } = seeded();
    commands.setChannelSample(0, { id: "not-a-hash", info: kick.info });
    commands.addSample({ id: A, info: { name: "", bytes: 1, ms: 1 } });
    expect(readProject(doc).samples).toEqual([]);
    expect(channel(doc, 0).instrument).toBe("kick");
  });

  it("taking the sample off leaves a Sampler with no sample", () => {
    const { doc, commands } = seeded();
    commands.setChannelSample(0, kick);
    commands.setChannelSample(0, null);
    expect(channel(doc, 0)).toMatchObject({ instrument: "sampler", sample: null });
  });

  it("two people loading different samples onto one channel settle on one, on both screens", () => {
    const net = new Network(2);
    seedProject(net.peer(0).doc, "p1", net.now());
    net.flush();
    net.peer(0).commands.setChannelSample(1, kick);
    net.peer(1).commands.setChannelSample(1, loop);
    net.flush();
    const [a, b] = [channel(net.peer(0).doc, 1), channel(net.peer(1).doc, 1)];
    expect(a).toEqual(b);
    expect([A, B]).toContain(a.sample);
    expect(readProject(net.peer(0).doc).samples).toHaveLength(2);
  });
});

describe("server repair: samples", () => {
  it("fixes a sample entry it can, removes one it can't, and keeps good ones", () => {
    const { doc, commands } = seeded();
    commands.addSample(kick);
    const samples = getSamples(doc);
    samples.set(B, { name: "  loop  ", bytes: 5.4, ms: 100 });
    samples.set("c".repeat(64), "junk");
    samples.set("short", kick.info);
    const fixes = repairDoc(doc, NOW).sort();
    expect(fixes).toEqual([`sample ${B} fixed`, `sample ${"c".repeat(64)} removed`, "sample short removed"]);
    expect(samples.get(B)).toEqual({ name: "loop", bytes: 5, ms: 100 });
    expect(repairDoc(doc, NOW)).toEqual([]);
  });

  it("a channel whose sample isn't in the list keeps its channel and loses the sample (optional reference)", () => {
    const { doc, commands } = seeded();
    commands.setChannelSample(2, kick);
    getSamples(doc).delete(A);
    getChannels(doc).set("3.smp", "not a hash");
    const fixes = repairDoc(doc, NOW).sort();
    expect(fixes).toEqual(["channels.2.smp cleared: sample " + A + " isn't in the project", "channels.3.smp removed"]);
    expect(channel(doc, 2)).toMatchObject({ instrument: "sampler", sample: null, deleted: null });
    expect(repairDoc(doc, NOW)).toEqual([]);
  });

  it("sampler parameters are checked like any device's", () => {
    const { doc, commands } = seeded();
    commands.setChannelSample(0, kick);
    commands.setChannelParams(0, "sampler", { gate: 2, start: 10, end: 90 });
    getChannels(doc).set("0.sampler.gate", 7);
    expect(repairDoc(doc, NOW)).toEqual(["channels.0.sampler.gate clamped"]);
    expect(channel(doc, 0).params.sampler).toEqual({ gate: 2, start: 10, end: 90 });
  });
});
