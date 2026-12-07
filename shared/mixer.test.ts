/**
 * The mixer (docs/03-data-model.md#mixer): master plus 16 inserts, effects in slots, sends that
 * can only go to higher inserts (so routing never loops), and channel routing.
 */
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createCommands } from "./commands";
import { createUndoManager } from "./undo";
import { getChannels, getMixer, readProject, seedProject } from "./doc";
import { repairDoc } from "./repair";
import { INSERTS } from "./schema";
import { Network } from "./test/network";

const NOW = 1_800_000_000_000;
function seeded() {
  const doc = new Y.Doc();
  seedProject(doc, "p1", NOW);
  return { doc, commands: createCommands(doc, { now: () => NOW }), undo: createUndoManager(doc, () => NOW) };
}
const mixer = (doc: Y.Doc) => readProject(doc).mixer;

describe("mixer", () => {
  it("a new project has the master and 16 inserts at their defaults, nothing stored", () => {
    const { doc } = seeded();
    const m = mixer(doc);
    expect(m).toHaveLength(INSERTS + 1);
    expect(m[0]).toEqual({ n: 0, name: "Master", vol: 100, pan: 0, sep: 0, effects: Array(8).fill(null), sends: {} });
    expect(m[3]!.name).toBe("Insert 3");
    expect(getMixer(doc).size).toBe(0);
  });

  it("volume, pan and names are one edit each; renaming back to the default stores nothing", () => {
    const { doc, commands, undo } = seeded();
    commands.setMixerTrack(2, { vol: 80, pan: -30 });
    commands.renameMixerTrack(2, " Drums ");
    expect(mixer(doc)[2]).toMatchObject({ vol: 80, pan: -30, name: "Drums" });
    commands.renameMixerTrack(2, "Insert 2");
    expect(getMixer(doc).has("2.name")).toBe(false);
    undo.undo();
    undo.undo();
    undo.undo();
    expect(mixer(doc)[2]).toMatchObject({ vol: 100, pan: 0, name: "Insert 2" });
  });

  it("stereo separation is a mixer setting from -100 (mono) to 100; bad values are repaired", () => {
    const { doc, commands, undo } = seeded();
    commands.setMixerTrack(3, { sep: -100 });
    expect(mixer(doc)[3]!.sep).toBe(-100);
    expect(undo.undo()?.label).toBe("Change Insert 3 stereo separation");
    expect(mixer(doc)[3]!.sep).toBe(0);
    commands.setMixerTrack(3, { sep: 400 });
    expect(mixer(doc)[3]!.sep).toBe(100);
    getMixer(doc).set("4.sep", "wide");
    getMixer(doc).set("5.sep", 250);
    repairDoc(doc, NOW);
    expect(getMixer(doc).get("4.sep")).toBe(0); // not a number: the default, as for volume and pan
    expect(getMixer(doc).get("5.sep")).toBe(100);
  });

  it("stereo separation mixes left and right: mono at -100, as it comes at 0, twice the side signal at 100", async () => {
    const { widthGains } = await import("../src/audio/mixer");
    // L' = same·L + cross·R. A hard-left signal (L = 1, R = 0):
    const out = (sep: number) => {
      const g = widthGains(sep);
      return [g.same, g.cross];
    };
    expect(out(-100)).toEqual([0.5, 0.5]); // both sides get half: mono
    expect(out(0)).toEqual([1, 0]);
    expect(out(100)).toEqual([1.5, -0.5]); // M = 0.5, S = 0.5 → S doubled: L 1.5, R -0.5
    expect(out(-50)).toEqual([0.75, 0.25]);
  });

  it("effects go in slots; removing or replacing one clears its settings (the next starts fresh)", () => {
    const { doc, commands } = seeded();
    commands.setEffect(1, 0, "eq");
    commands.setEffectParams(1, 0, { low: 4.25, nonsense: 3 });
    expect(mixer(doc)[1]!.effects[0]).toEqual({ device: "eq", params: { low: 4.3 } });
    commands.setEffect(1, 0, "reverb");
    expect(mixer(doc)[1]!.effects[0]).toEqual({ device: "reverb", params: {} });
    commands.setEffect(1, 0, "eq");
    expect(mixer(doc)[1]!.effects[0]!.params).toEqual({});
    commands.setEffectParams(1, 0, { low: 2 });
    commands.setEffect(1, 0, null);
    commands.setEffect(1, 0, "eq");
    expect(mixer(doc)[1]!.effects[0]!.params).toEqual({});
    // Switching off, then removing: the next effect in the slot is on.
    commands.setEffectOn(1, 0, false);
    expect(mixer(doc)[1]!.effects[0]!.off).toBe(true);
    commands.setEffect(1, 0, "comp");
    expect(mixer(doc)[1]!.effects[0]).toEqual({ device: "comp", params: {} });
    commands.setEffect(1, 0, null);
    expect(mixer(doc)[1]!.effects[0]).toBeNull();
    commands.setEffect(1, 0, "theremin");
    commands.setEffect(1, 9, "eq");
    expect(mixer(doc)[1]!.effects.every((e) => e === null)).toBe(true);
  });

  it("sends only go to higher inserts (no loops); level 0 removes the send", () => {
    const { doc, commands } = seeded();
    commands.setSend(2, 5, 40);
    commands.setSend(5, 2, 40);
    commands.setSend(3, 3, 40);
    expect(mixer(doc)[2]!.sends).toEqual({ 5: 40 });
    expect(mixer(doc)[5]!.sends).toEqual({});
    commands.setSend(2, 5, 0);
    expect(getMixer(doc).size).toBe(0);
  });

  it("a channel is routed to a mixer track; Master stores nothing", () => {
    const { doc, commands, undo } = seeded();
    commands.setChannelOut(0, 4);
    expect(readProject(doc).channels.find((c) => c.ch === 0)!.out).toBe(4);
    commands.setChannelOut(0, 0);
    expect(getChannels(doc).has("0.out")).toBe(false);
    undo.undo();
    expect(readProject(doc).channels.find((c) => c.ch === 0)!.out).toBe(4);
    commands.setChannelOut(0, 99);
    expect(readProject(doc).channels.find((c) => c.ch === 0)!.out).toBe(4);
  });

  it("two people changing one track's volume and its pan at once both keep their change", () => {
    const net = new Network(2);
    seedProject(net.peer(0).doc, "p1", net.now());
    net.flush();
    net.peer(0).commands.setMixerTrack(1, { vol: 70 });
    net.peer(1).commands.setMixerTrack(1, { pan: 40 });
    net.flush();
    for (const p of net.peers) expect(mixer(p.doc)[1]).toMatchObject({ vol: 70, pan: 40 });
  });
});

describe("server repair: mixer", () => {
  it("values written by commands are never changed by the server (decimal steps round the same way)", () => {
    const { doc, commands } = seeded();
    commands.setEffect(1, 0, "eq");
    for (const v of [0.7, -2.9, 4.3, 17.1, -0.3]) commands.setEffectParams(1, 0, { mid: v, low: -v });
    commands.setEffectParams(1, 0, { q: 0.7 });
    expect(repairDoc(doc, NOW)).toEqual([]);
  });

  it("removes loops, unknown keys and effects, and the master's name; clamps values", () => {
    const { doc, commands } = seeded();
    commands.setEffect(1, 0, "comp");
    const m = getMixer(doc);
    m.set("5.send2", 50);
    m.set("1.fx1", "theremin");
    m.set("0.name", "Main");
    m.set("1.vol", 400);
    m.set("1.fx0.comp.ratio", 99);
    m.set("17.vol", 50);
    getChannels(doc).set("2.out", 40);
    const fixes = repairDoc(doc, NOW).sort();
    expect(fixes).toEqual([
      "channels.2.out removed",
      "mixer.0.name removed",
      "mixer.1.fx0.comp.ratio clamped",
      "mixer.1.fx1 removed",
      "mixer.1.vol clamped",
      "mixer.17.vol removed",
      "mixer.5.send2 removed",
    ]);
    expect(mixer(doc)[1]).toMatchObject({ vol: 125, effects: [{ device: "comp", params: { ratio: 20 } }, null, null, null, null, null, null, null] });
    expect(repairDoc(doc, NOW)).toEqual([]);
  });
});
