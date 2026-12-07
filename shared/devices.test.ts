/**
 * The device registry (docs/06-audio-engine.md#devices): descriptions in shared/devices.ts,
 * sounds in src/audio/devices/. Parameters are stored per channel as "{ch}.{device}.{param}".
 */
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { DEVICES, EFFECT_SPECS, INSTRUMENT_SPECS, formatParam, paramFromUnit, paramToUnit, readParam } from "./devices";
import { INSTRUMENT_DEVICES } from "../src/audio/devices";
import { EFFECT_DEVICES } from "../src/audio/effects";
import { createCommands } from "./commands";
import { createUndoManager } from "./undo";
import { getChannels, readProject, seedProject } from "./doc";
import { repairDoc } from "./repair";

const NOW = 1_800_000_000_000;
function seeded() {
  const doc = new Y.Doc();
  seedProject(doc, "p1", NOW);
  return { doc, commands: createCommands(doc, { now: () => NOW }), undo: createUndoManager(doc, () => NOW) };
}
const channel = (doc: Y.Doc, ch: number) => readProject(doc).channels.find((c) => c.ch === ch)!;

describe("device registry", () => {
  it("every described instrument has a sound, and every sound is described", () => {
    expect(Object.keys(INSTRUMENT_DEVICES).sort()).toEqual(INSTRUMENT_SPECS.map((s) => s.id).sort());
    for (const [id, device] of Object.entries(INSTRUMENT_DEVICES)) expect(device.id).toBe(id);
  });

  it("every described effect has a sound, and every sound is described", () => {
    expect(Object.keys(EFFECT_DEVICES).sort()).toEqual(EFFECT_SPECS.map((s) => s.id).sort());
    for (const [id, device] of Object.entries(EFFECT_DEVICES)) expect(device.id).toBe(id);
  });

  it("parameters are well formed: unique short ids, default inside the range and on the step", () => {
    for (const d of DEVICES) {
      expect(d.id).toMatch(/^[a-z0-9]{1,16}$/);
      const ids = d.params.map((p) => p.id);
      expect(new Set(ids).size).toBe(ids.length);
      for (const p of d.params) {
        expect(p.id).toMatch(/^[a-z0-9]{1,16}$/);
        expect(p.min).toBeLessThan(p.max);
        expect(readParam(p, p.def)).toBe(p.def);
      }
    }
  });

  it("knob position and value map both ways within one step", () => {
    for (const d of DEVICES)
      for (const p of d.params)
        for (const v of [p.min, p.def, p.max]) expect(Math.abs(paramFromUnit(p, paramToUnit(p, v)) - v)).toBeLessThanOrEqual(p.step);
  });

  it("values are shown with their unit", () => {
    const decay = INSTRUMENT_SPECS[0].params[0];
    expect(formatParam(decay, 420)).toBe("420 ms");
    expect(formatParam(decay, 1500)).toBe("1.50 s");
    expect(formatParam(INSTRUMENT_SPECS[1].params[1], 1500)).toBe("1.50 kHz");
  });
});

describe("device parameters on channels", () => {
  it("unset parameters are absent (defaults apply); setting one stores it, clamped, as one undo step", () => {
    const { doc, commands, undo } = seeded();
    expect(channel(doc, 0).params).toEqual({});
    commands.setChannelParams(0, "kick", { decay: 99999 });
    expect(channel(doc, 0).params).toEqual({ kick: { decay: 2000 } });
    undo.undo();
    expect(channel(doc, 0).params).toEqual({});
  });

  it("setting a parameter to the value it already has writes nothing", () => {
    const { doc, commands } = seeded();
    let updates = 0;
    doc.on("update", () => updates++);
    commands.setChannelParams(0, "kick", { decay: 420 });
    commands.setChannelParams(0, "kick", { nonsense: 5 });
    expect(updates).toBe(0);
  });

  it("switching instrument and back keeps each instrument's settings", () => {
    const { doc, commands } = seeded();
    commands.setChannelParams(3, "bass", { glide: 120 });
    commands.setChannelInstrument(3, "keys");
    commands.setChannelParams(3, "keys", { bright: 2000 });
    commands.setChannelInstrument(3, "bass");
    expect(channel(doc, 3).params).toEqual({ bass: { glide: 120 }, keys: { bright: 2000 } });
  });

  it("server repair clamps a bad value, removes unknown devices and parameters, keeps good ones", () => {
    const { doc, commands } = seeded();
    commands.setChannelParams(1, "clap", { tone: 900 });
    const channels = getChannels(doc);
    channels.set("0.kick.decay", 5);
    channels.set("0.kick.wobble", 1);
    channels.set("0.theremin.decay", 1);
    const fixes = repairDoc(doc, NOW).sort();
    expect(fixes).toEqual(["channels.0.kick.decay clamped", "channels.0.kick.wobble removed", "channels.0.theremin.decay removed"]);
    expect(channels.get("0.kick.decay")).toBe(60);
    expect(channels.get("1.clap.tone")).toBe(900);
    expect(repairDoc(doc, NOW)).toEqual([]);
  });

  it("parameters set while adding a channel are part of that channel (undo bins it, redo keeps them)", () => {
    const { doc, commands, undo } = seeded();
    const ch = commands.addChannel("hat")!;
    commands.setChannelParams(ch, "hat", { decay: 300 });
    undo.undo();
    expect(channel(doc, ch).params).toEqual({});
    undo.undo();
    expect(channel(doc, ch).deleted).not.toBeNull();
    undo.redo();
    undo.redo();
    expect(channel(doc, ch)).toMatchObject({ deleted: null, params: { hat: { decay: 300 } } });
  });
});
