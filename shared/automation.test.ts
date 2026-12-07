/**
 * Automation clips (docs/03-data-model.md#automation): FL-style curves over the song for one
 * setting each. Straight lines between points; values 0–1 of the setting's range.
 */
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createCommands } from "./commands";
import { createUndoManager } from "./undo";
import { getClips, readProject, seedProject } from "./doc";
import { repairDoc } from "./repair";
import { isAutoClip } from "./schema";
import { autoTarget, fromUnit, parseAutoTarget, targetSpec, valueAt } from "./automation";
import { songProgram } from "../src/audio/program";

const NOW = 1_800_000_000_000;
function seeded() {
  const doc = new Y.Doc();
  seedProject(doc, "p1", NOW);
  return { doc, commands: createCommands(doc, { now: () => NOW }), undo: createUndoManager(doc, () => NOW) };
}
const autos = (doc: Y.Doc) => readProject(doc).clips.map((c) => c.clip).filter(isAutoClip);

describe("automation targets and curves", () => {
  it("targets are channel and mixer volume and pan, and smooth effect settings; nothing else", () => {
    expect(parseAutoTarget(autoTarget.channel(3, "vol"))).toEqual({ kind: "channel", ch: 3, field: "vol" });
    expect(parseAutoTarget(autoTarget.mixer(16, "pan"))).toEqual({ kind: "mixer", n: 16, field: "pan" });
    expect(parseAutoTarget(autoTarget.effect(2, 7, "highcut"))).toEqual({ kind: "effect", n: 2, slot: 7, param: "highcut" });
    for (const bad of ["mix:17:vol", "fx:1:8:highcut", "fx:1:0:time", "ch:1:root", "nope", 5]) expect(parseAutoTarget(bad)).toBeNull();
  });

  it("the curve is straight between points and flat outside them", () => {
    const pts = [{ t: 100, v: 0.2 }, { t: 300, v: 0.6 }, { t: 300, v: 1 }];
    expect(valueAt(pts, 0)).toBe(0.2);
    expect(valueAt(pts, 200)).toBeCloseTo(0.4);
    expect(valueAt(pts, 300)).toBe(0.6);
    expect(valueAt(pts, 1000)).toBe(1);
  });

  it("0–1 maps onto the setting's range, along its curve (frequencies exponential)", () => {
    const vol = targetSpec(parseAutoTarget("ch:0:vol")!)!;
    expect(fromUnit(vol, 0.8)).toBe(100);
    const cut = targetSpec(parseAutoTarget("fx:1:0:highcut")!, "eq")!;
    expect(fromUnit(cut, 0)).toBe(1000);
    expect(fromUnit(cut, 1)).toBeCloseTo(20000);
    expect(fromUnit(cut, 0.5)).toBeCloseTo(Math.sqrt(1000 * 20000));
    // An effect target only moves the effect in its slot if that effect has the setting.
    expect(targetSpec(parseAutoTarget("fx:1:0:highcut")!, "reverb")).toBeNull();
    expect(targetSpec(parseAutoTarget("fx:1:0:highcut")!, null)).toBeNull();
  });
});

describe("automation clips", () => {
  it("Create automation clip: a flat curve at the current value, on the first free track; one undo step", () => {
    const { doc, commands, undo } = seeded();
    commands.addClips([{ pattern: "p1", track: 0, tick: 0, len: 3840 }]);
    const id = commands.addAutomationClip("mix:1:vol", 0.8, 15360);
    expect(id).not.toBeNull();
    expect(autos(doc)).toEqual([{ auto: "mix:1:vol", track: 1, tick: 0, len: 15360, points: [{ t: 0, v: 0.8 }, { t: 15360, v: 0.8 }] }]);
    expect(repairDoc(doc, NOW)).toEqual([]);
    undo.undo();
    expect(autos(doc)).toEqual([]);
  });

  it("points are edited as one value: kept sorted, values 0–1; resizing keeps them", () => {
    const { doc, commands } = seeded();
    const id = commands.addAutomationClip("ch:0:pan", 0.5, 3840)!;
    commands.updateClips([{ id, patch: { points: [{ t: 3000, v: 1 }, { t: 0, v: 0 }, { t: 9999, v: 2 }] } }]);
    expect(autos(doc)[0]!.points).toEqual([{ t: 0, v: 0 }, { t: 3000, v: 1 }, { t: 9999, v: 1 }]);
    commands.updateClips([{ id, patch: { len: 7680 } }]);
    expect(autos(doc)[0]).toMatchObject({ len: 7680, points: [{ t: 0, v: 0 }, { t: 3000, v: 1 }, { t: 9999, v: 1 }] });
  });

  it("shortening a clip and lengthening it again keeps its curve (finding 38); the server accepts it", () => {
    const { doc, commands } = seeded();
    const id = commands.addAutomationClip("ch:0:vol", 0.5, 15360)!;
    const sweep = [{ t: 0, v: 0 }, { t: 7680, v: 0.5 }, { t: 15360, v: 1 }];
    commands.updateClips([{ id, patch: { points: sweep } }]);
    commands.updateClips([{ id, patch: { len: 3840 } }]);
    expect(autos(doc)[0]).toMatchObject({ len: 3840, points: sweep });
    // While short, it plays the curve up to its end: a quarter of the way up.
    expect(valueAt(autos(doc)[0]!.points, 3840)).toBeCloseTo(0.25);
    commands.updateClips([{ id, patch: { len: 15360 } }]);
    expect(autos(doc)[0]).toMatchObject({ len: 15360, points: sweep });
    // Repair leaves the shortened clip alone.
    commands.updateClips([{ id, patch: { len: 3840 } }]);
    repairDoc(doc, NOW);
    expect(autos(doc)[0]).toMatchObject({ len: 3840, points: sweep });
  });

  it("repair removes bad clips and clips for a channel that doesn't exist; keeps others", () => {
    const { doc, commands } = seeded();
    commands.addAutomationClip("mix:2:vol", 0.5, 3840);
    const clips = getClips(doc);
    clips.set("badtarget", { auto: "mix:99:vol", track: 0, tick: 0, len: 10, points: [{ t: 0, v: 0 }] });
    clips.set("nopoints", { auto: "mix:1:vol", track: 0, tick: 0, len: 10, points: [] });
    clips.set("ghost", { auto: "ch:5000:vol", track: 0, tick: 0, len: 10, points: [{ t: 0, v: 0 }] });
    const fixes = repairDoc(doc, NOW).sort();
    expect(fixes).toEqual(["clip badtarget removed", "clip ghost removed: channel 5000 doesn't exist", "clip nopoints removed"]);
    expect(autos(doc)).toHaveLength(1);
  });

  it("the song program carries them (muted ones and muted tracks stay silent)", () => {
    const { doc, commands } = seeded();
    commands.addAutomationClip("mix:1:vol", 0.2, 3840);
    const muted = commands.addAutomationClip("mix:2:vol", 0.2, 3840)!;
    commands.updateClips([{ id: muted, patch: { mute: true } }]);
    const p = readProject(doc);
    expect(songProgram(p.clips, p.patterns).automation.map((a) => a.target)).toEqual(["mix:1:vol"]);
  });
});
