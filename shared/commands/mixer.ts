/** The mixer: track settings, effects, sends, and channel routing. One transaction, one undo step each (see `../commands.ts`). */
import { channelKey, defaultMixerName, FX_SLOTS, INSERTS, MIXER_LIMITS, type ChannelIndex } from "../schema";
import { getChannels, getMixer } from "../doc";
import { deviceSpec, isEffect, paramSpec, readParam } from "../devices";
import { cleanText, readNumber } from "../model/fields";
import { mixerKey, readMixer } from "../model/mixer";
import { MIXER_FIELD_SPECS, SEND_SPEC } from "../model/specs";
import type { CommandContext } from "./context";

const isTrack = (n: number) => Number.isInteger(n) && n >= 0 && n <= INSERTS;
const isSlot = (s: number) => Number.isInteger(s) && s >= 0 && s < FX_SLOTS;

export function mixerCommands(ctx: CommandContext) {
  const { doc, transact, channelInfo } = ctx;
  const track = (n: number) => readMixer(getMixer(doc))[n];

  return {
    /** Volume, pan and/or stereo separation of a mixer track: one edit (a fader drag commits once). */
    setMixerTrack(n: number, patch: { vol?: number; pan?: number; sep?: number }) {
      const t = isTrack(n) ? track(n) : undefined;
      if (!t) return;
      const writes: [string, number][] = [];
      for (const field of ["vol", "pan", "sep"] as const) {
        const v = patch[field];
        if (v === undefined) continue;
        const next = readNumber(MIXER_FIELD_SPECS[field], v);
        if (next !== t[field]) writes.push([mixerKey.field(n, field), next]);
      }
      if (!writes.length) return;
      const names = { vol: "volume", pan: "pan", sep: "stereo separation" } as const;
      const what = writes.length === 1 ? names[writes[0]![0].split(".")[1] as keyof typeof names] : "settings";
      transact(`Change ${t.name} ${what}`, null, () => writes.forEach(([k, v]) => getMixer(doc).set(k, v)));
    },

    renameMixerTrack(n: number, name: string) {
      const t = isTrack(n) && n > 0 ? track(n) : undefined;
      if (!t) return;
      const next = cleanText(name, MIXER_FIELD_SPECS.name.max);
      const key = mixerKey.field(n, "name");
      if (!next || next === defaultMixerName(n)) {
        if (getMixer(doc).has(key)) transact(`Rename ${t.name}`, null, () => getMixer(doc).delete(key));
        return;
      }
      if (next !== t.name) transact(`Rename ${t.name}`, null, () => getMixer(doc).set(key, next));
    },

    /**
     * Puts an effect in a slot (null removes it). A removed or replaced effect's settings go with
     * it, so the next one starts fresh, as in FL (owner, 28 Nov 2026: settings used to come back).
     */
    setEffect(n: number, slot: number, device: string | null) {
      const t = isTrack(n) && isSlot(slot) ? track(n) : undefined;
      if (!t || (device !== null && !isEffect(device))) return;
      const current = t.effects[slot]?.device ?? null;
      if (current === device) return;
      const key = mixerKey.slot(n, slot);
      const name = deviceSpec(device ?? current ?? "")?.name ?? "effect";
      transact(device ? `Add ${name} to ${t.name}` : `Remove ${name} from ${t.name}`, null, () => {
        const mixer = getMixer(doc);
        // Everything stored for this slot (settings, on/off) goes; the new effect starts at its defaults.
        for (const k of [...mixer.keys()]) if (k.startsWith(`${key}.`)) mixer.delete(k);
        if (device) mixer.set(key, device);
        else mixer.delete(key);
      });
    },

    /** Switches a slot's effect on or off (bypass, FL's slot switch). Its settings stay. */
    setEffectOn(n: number, slot: number, on: boolean) {
      const t = isTrack(n) && isSlot(slot) ? track(n) : undefined;
      const fx = t?.effects[slot];
      if (!t || !fx || (fx.off !== true) === on) return;
      const name = deviceSpec(fx.device)?.name ?? "effect";
      const key = mixerKey.off(n, slot);
      transact(`${on ? "Turn on" : "Turn off"} ${name} on ${t.name}`, null, () => (on ? getMixer(doc).delete(key) : getMixer(doc).set(key, 1)));
    },

    /** Sets an effect's parameters: one edit (a knob drag commits once). */
    setEffectParams(n: number, slot: number, values: Readonly<Record<string, number>>) {
      const t = isTrack(n) && isSlot(slot) ? track(n) : undefined;
      const fx = t?.effects[slot];
      if (!t || !fx) return;
      const writes: [string, number, string][] = [];
      for (const [id, value] of Object.entries(values)) {
        const spec = paramSpec(fx.device, id);
        if (!spec) continue;
        const next = readParam(spec, value);
        if (next !== readParam(spec, fx.params[id])) writes.push([mixerKey.param(n, slot, fx.device, id), next, spec.name]);
      }
      if (!writes.length) return;
      const what = writes.length === 1 ? writes[0]![2].toLowerCase() : "settings";
      transact(`Change ${t.name} ${deviceSpec(fx.device)!.name} ${what}`, null, () => writes.forEach(([k, v]) => getMixer(doc).set(k, v)));
    },

    /** Send level from track n to a higher insert (FL's send knobs); 0 removes the send. */
    setSend(n: number, to: number, level: number) {
      const t = isTrack(n) && isTrack(to) && to > n ? track(n) : undefined;
      if (!t) return;
      const next = readNumber(SEND_SPEC, level);
      if (next === (t.sends[to] ?? 0)) return;
      const key = mixerKey.send(n, to);
      transact(`Change ${t.name} send`, null, () => (next ? getMixer(doc).set(key, next) : getMixer(doc).delete(key)));
    },

    /** Routes a channel to a mixer track (0 = Master), as FL's channel "Mixer track". */
    setChannelOut(ch: ChannelIndex, n: number) {
      const info = channelInfo(ch);
      if (!info || !isTrack(n) || info.out === n) return;
      const key = channelKey(ch, "out");
      transact(`Route ${info.name} to ${n === 0 ? "Master" : `Insert ${n}`}`, null, () =>
        n === 0 ? getChannels(doc).delete(key) : getChannels(doc).set(key, n),
      );
    },
  };
}

export { MIXER_LIMITS };
