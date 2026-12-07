/** Random DAWble actions and a replayer, shared by the fuzz test and repro tests. */
import fc from "fast-check";
import { Network } from "./network";
import { readProject, seedProject } from "../doc";
import { INSTRUMENTS, LENGTH_STEPS, type ChannelIndex } from "../schema";

export type Action =
  | { kind: "toggle"; peer: number; pick: number; ch: number; step: number }
  | { kind: "add"; peer: number; pick: number; ch: number; tick: number; len: number; pitch: number }
  | { kind: "move"; peer: number; pick: number; noteIdx: number; dTick: number; dPitch: number }
  | { kind: "delete"; peer: number; pick: number; noteIdx: number }
  | { kind: "bpm"; peer: number; bpm: number }
  | { kind: "paint"; peer: number; pick: number; ch: number; from: number; count: number; on: boolean }
  | { kind: "duplicate"; peer: number; pick: number }
  | { kind: "createPattern"; peer: number }
  | { kind: "binPattern"; peer: number; pick: number; restore: boolean }
  | { kind: "length"; peer: number; pick: number; which: number }
  | { kind: "undo"; peer: number; redo: boolean }
  | { kind: "mute"; peer: number; pick: number; noteIdx: number; on: boolean }
  | { kind: "slice"; peer: number; pick: number; noteIdx: number; at: number }
  | { kind: "channel"; peer: number; ch: number; vol: number; pan: number }
  | { kind: "placeClip"; peer: number; pick: number; track: number; tick: number; len: number }
  | { kind: "moveClip"; peer: number; clipIdx: number; dTick: number; dTrack: number; len: number }
  | { kind: "deleteClip"; peer: number; clipIdx: number }
  | { kind: "renameTrack"; peer: number; track: number; name: string }
  | { kind: "addChannel"; peer: number; inst: number; after: number }
  | { kind: "editChannel"; peer: number; pick: number; op: number; value: number }
  | { kind: "deliver"; pick: number; count: number }
  | { kind: "offline"; peer: number; online: boolean };

const peer = fc.integer({ min: 0, max: 2 });
const pick = fc.nat();
export const action: fc.Arbitrary<Action> = fc.oneof(
  fc.record({ kind: fc.constant("toggle" as const), peer, pick, ch: fc.integer({ min: 0, max: 4 }), step: fc.integer({ min: 0, max: 15 }) }),
  fc.record({ kind: fc.constant("add" as const), peer, pick, ch: fc.integer({ min: 0, max: 4 }), tick: fc.integer({ min: 0, max: 15359 }), len: fc.integer({ min: 1, max: 3840 }), pitch: fc.integer({ min: 24, max: 96 }) }),
  fc.record({ kind: fc.constant("move" as const), peer, pick, noteIdx: fc.nat(), dTick: fc.integer({ min: -960, max: 960 }), dPitch: fc.integer({ min: -12, max: 12 }) }),
  fc.record({ kind: fc.constant("delete" as const), peer, pick, noteIdx: fc.nat() }),
  fc.record({ kind: fc.constant("bpm" as const), peer, bpm: fc.integer({ min: 20, max: 300 }) }),
  fc.record({ kind: fc.constant("paint" as const), peer, pick, ch: fc.integer({ min: 0, max: 4 }), from: fc.integer({ min: 0, max: 60 }), count: fc.integer({ min: 1, max: 8 }), on: fc.boolean() }),
  fc.record({ kind: fc.constant("duplicate" as const), peer, pick }),
  fc.record({ kind: fc.constant("createPattern" as const), peer }),
  fc.record({ kind: fc.constant("binPattern" as const), peer, pick, restore: fc.boolean() }),
  fc.record({ kind: fc.constant("length" as const), peer, pick, which: fc.integer({ min: 0, max: 2 }) }),
  fc.record({ kind: fc.constant("undo" as const), peer, redo: fc.boolean() }),
  fc.record({ kind: fc.constant("mute" as const), peer, pick, noteIdx: fc.nat(), on: fc.boolean() }),
  fc.record({ kind: fc.constant("slice" as const), peer, pick, noteIdx: fc.nat(), at: fc.integer({ min: 0, max: 3840 }) }),
  fc.record({ kind: fc.constant("channel" as const), peer, ch: fc.integer({ min: 0, max: 4 }), vol: fc.integer({ min: -20, max: 200 }), pan: fc.integer({ min: -150, max: 150 }) }),
  fc.record({ kind: fc.constant("placeClip" as const), peer, pick, track: fc.integer({ min: 0, max: 20 }), tick: fc.integer({ min: 0, max: 40000 }), len: fc.integer({ min: 1, max: 20000 }) }),
  fc.record({ kind: fc.constant("moveClip" as const), peer, clipIdx: fc.nat(), dTick: fc.integer({ min: -8000, max: 8000 }), dTrack: fc.integer({ min: -3, max: 3 }), len: fc.integer({ min: 0, max: 20000 }) }),
  fc.record({ kind: fc.constant("deleteClip" as const), peer, clipIdx: fc.nat() }),
  fc.record({ kind: fc.constant("addChannel" as const), peer, inst: fc.integer({ min: 0, max: 4 }), after: fc.integer({ min: -1, max: 8 }) }),
  fc.record({ kind: fc.constant("editChannel" as const), peer, pick, op: fc.integer({ min: 0, max: 5 }), value: fc.integer({ min: -2, max: 14 }) }),
  fc.record({ kind: fc.constant("renameTrack" as const), peer, track: fc.integer({ min: -1, max: 17 }), name: fc.oneof(fc.constant(""), fc.string({ maxLength: 40 })) }),
  fc.record({ kind: fc.constant("deliver" as const), pick, count: fc.integer({ min: 1, max: 6 }) }),
  fc.record({ kind: fc.constant("offline" as const), peer, online: fc.boolean() }),
);

export function run(actions: Action[], onStep?: (net: Network, index: number) => void) {
  const net = new Network(3);
  seedProject(net.peer(0).doc, "seed", net.now());
  net.flush();
  for (const [index, a] of actions.entries()) {
    apply(net, a);
    onStep?.(net, index);
  }
  net.settle();
  return net;
}

function apply(net: Network, a: Action) {
  {
    if (a.kind === "deliver") {
      for (let i = 0; i < a.count; i++) net.deliverOne(a.pick + i);
      return;
    }
    const p = net.peer(a.peer);
    const snapshot = () => readProject(p.doc);
    const patternId = (n: number) => {
      const list = snapshot().patterns;
      return list.length ? list[n % list.length]!.id : undefined;
    };
    switch (a.kind) {
      case "toggle": {
        const id = patternId(a.pick);
        if (id) p.commands.toggleStep(id, a.ch as ChannelIndex, a.step);
        break;
      }
      case "add": {
        const id = patternId(a.pick);
        if (id) p.commands.addNote(id, { ch: a.ch as ChannelIndex, tick: a.tick, len: a.len, pitch: a.pitch });
        break;
      }
      case "move":
      case "delete": {
        const pat = snapshot().patterns[a.pick % Math.max(1, snapshot().patterns.length)];
        const entry = pat?.notes[a.noteIdx % Math.max(1, pat.notes.length)];
        if (!pat || !entry) break;
        if (a.kind === "delete") p.commands.deleteNotes(pat.id, [entry.id]);
        else
          p.commands.updateNotes(pat.id, [
            { id: entry.id, patch: { tick: entry.note.tick + a.dTick, pitch: entry.note.pitch + a.dPitch } },
          ]);
        break;
      }
      case "bpm":
        p.commands.setBpm(a.bpm);
        break;
      case "paint": {
        const id = patternId(a.pick);
        const steps = Array.from({ length: a.count }, (_, i) => ({ step: a.from + i, on: a.on }));
        if (id) p.commands.setSteps(id, a.ch as ChannelIndex, steps);
        break;
      }
      case "duplicate": {
        const id = patternId(a.pick);
        if (id) p.commands.duplicatePattern(id);
        break;
      }
      case "createPattern":
        p.commands.createPattern();
        break;
      case "binPattern": {
        const id = patternId(a.pick);
        if (id) (a.restore ? p.commands.restorePattern : p.commands.deletePattern)(id);
        break;
      }
      case "length": {
        const id = patternId(a.pick);
        if (id) p.commands.setPatternLength(id, LENGTH_STEPS[a.which]!);
        break;
      }
      case "undo":
        if (a.redo) p.undo.redo();
        else p.undo.undo();
        break;
      case "mute":
      case "slice": {
        const pat = snapshot().patterns[a.pick % Math.max(1, snapshot().patterns.length)];
        const entry = pat?.notes[a.noteIdx % Math.max(1, pat.notes.length)];
        if (!pat || !entry) break;
        if (a.kind === "mute") p.commands.updateNotes(pat.id, [{ id: entry.id, patch: { mute: a.on } }]);
        else p.commands.sliceNotes(pat.id, [entry.id], entry.note.tick + (a.at % Math.max(1, entry.note.len)));
        break;
      }
      case "channel":
        p.commands.setChannel(a.ch as ChannelIndex, { vol: a.vol, pan: a.pan });
        break;
      case "placeClip": {
        const id = patternId(a.pick);
        if (id) p.commands.addClips([{ pattern: id, track: a.track, tick: a.tick, len: a.len }]);
        break;
      }
      case "addChannel": {
        const live = snapshot().channels.filter((c) => c.deleted === null);
        const ch = p.commands.addChannel(INSTRUMENTS[a.inst]!.id, a.after >= 0 ? live[a.after % live.length]?.ch : undefined);
        if (ch !== null) p.commands.setSteps(snapshot().patterns[0]?.id ?? "", ch, [{ step: a.inst, on: true }]);
        break;
      }
      case "editChannel": {
        const all = snapshot().channels;
        const c = all[a.pick % all.length];
        if (!c) break;
        if (a.op === 0) p.commands.deleteChannel(c.ch);
        else if (a.op === 1) p.commands.restoreChannel(c.ch);
        else if (a.op === 2) p.commands.moveChannel(c.ch, a.value % 2 ? 1 : -1);
        else if (a.op === 3) p.commands.setChannelColor(c.ch, a.value);
        else if (a.op === 4) p.commands.renameChannel(c.ch, `Ch ${a.value}`);
        else p.commands.setChannelInstrument(c.ch, INSTRUMENTS[Math.abs(a.value) % 5]!.id);
        break;
      }
      case "renameTrack":
        p.commands.renameTrack(a.track, a.name);
        break;
      case "moveClip":
      case "deleteClip": {
        const clips = snapshot().clips;
        const entry = clips[a.clipIdx % Math.max(1, clips.length)];
        if (!entry) break;
        if (a.kind === "deleteClip") p.commands.deleteClips([entry.id]);
        else
          p.commands.updateClips([
            { id: entry.id, patch: { tick: entry.clip.tick + a.dTick, track: entry.clip.track + a.dTrack, ...(a.len ? { len: a.len } : {}) } },
          ]);
        break;
      }
      case "offline":
        if (a.online) net.reconnect(a.peer);
        else net.disconnect(a.peer);
        break;
    }
  }
}

