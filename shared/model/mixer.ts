/**
 * `mixer`: the master (0) and insert tracks (1–16), flat keys (docs/03-data-model.md#mixer):
 * - `"{n}.vol"`, `"{n}.pan"`, `"{n}.sep"` (stereo separation), `"{n}.name"`;
 * - `"{n}.fx{s}"` = the effect in slot s (0–7), `"{n}.fx{s}.{device}.{param}"` its settings (kept
 *   per device, so swapping an effect and back keeps them);
 * - `"{n}.fx{s}.off"` = 1 when that slot's effect is switched off (bypassed);
 * - `"{n}.send{m}"` = send level to insert m, only where m > n: routing can never loop.
 * A missing key means the default (volume 100 %, centre, empty slot, no send).
 */
import type * as Y from "yjs";
import { defaultMixerName, FX_SLOTS, INSERTS, type EffectSlot, type MixerTrack } from "../schema";
import { cleanText, readNumber, repairValue, type FieldSpec } from "./fields";
import { deviceSpec, paramSpec, readParam } from "../devices";
import { EFFECT_OFF_SPEC, EFFECT_SLOT_SPEC, MIXER_FIELD_SPECS, SEND_SPEC } from "./specs";
import { applyRepair, type RootSpec } from "./root";

export type MixerKey =
  | { kind: "field"; n: number; field: keyof typeof MIXER_FIELD_SPECS }
  | { kind: "slot"; n: number; slot: number }
  | { kind: "off"; n: number; slot: number }
  | { kind: "param"; n: number; slot: number; device: string; param: string }
  | { kind: "send"; n: number; to: number };

/** Reads a mixer key; null for anything that isn't one (including sends that would loop). */
export function parseMixerKey(key: string): MixerKey | null {
  const off = /^(\d{1,2})\.fx([0-7])\.off$/.exec(key);
  if (off) return Number(off[1]) > INSERTS ? null : { kind: "off", n: Number(off[1]), slot: Number(off[2]) };
  const m = /^(\d{1,2})\.(?:(vol|pan|sep|name)|fx([0-7])(?:\.([a-z0-9]{1,16})\.([a-z0-9]{1,16}))?|send(\d{1,2}))$/.exec(key);
  if (!m) return null;
  const n = Number(m[1]);
  if (n > INSERTS) return null;
  if (m[2]) return { kind: "field", n, field: m[2] as keyof typeof MIXER_FIELD_SPECS };
  if (m[3] !== undefined && m[4] === undefined) return { kind: "slot", n, slot: Number(m[3]) };
  if (m[3] !== undefined) {
    const device = m[4]!;
    if (deviceSpec(device)?.kind !== "effect" || !paramSpec(device, m[5]!)) return null;
    return { kind: "param", n, slot: Number(m[3]), device, param: m[5]! };
  }
  const to = Number(m[6]);
  return to > n && to <= INSERTS ? { kind: "send", n, to } : null;
}

export const mixerKey = {
  field: (n: number, field: keyof typeof MIXER_FIELD_SPECS) => `${n}.${field}`,
  slot: (n: number, slot: number) => `${n}.fx${slot}`,
  off: (n: number, slot: number) => `${n}.fx${slot}.off`,
  param: (n: number, slot: number, device: string, param: string) => `${n}.fx${slot}.${device}.${param}`,
  send: (n: number, to: number) => `${n}.send${to}`,
};

/** Every mixer track, defaults filled in. */
export function readMixer(map: Y.Map<unknown>): MixerTrack[] {
  const raw = Array.from({ length: INSERTS + 1 }, () => ({
    fields: {} as Record<string, unknown>,
    slots: new Map<number, string>(),
    offs: new Set<number>(),
    params: new Map<string, Record<string, number>>(),
    sends: {} as Record<number, number>,
  }));
  for (const [key, value] of map.entries()) {
    const k = parseMixerKey(key);
    if (!k) continue;
    const r = raw[k.n]!;
    if (k.kind === "field") r.fields[k.field] = value;
    else if (k.kind === "off") {
      if (value === 1) r.offs.add(k.slot);
    } else if (k.kind === "slot") {
      if (EFFECT_SLOT_SPEC.options.includes(value as never)) r.slots.set(k.slot, value as string);
    } else if (k.kind === "param") {
      const at = `${k.slot}.${k.device}`;
      const p = r.params.get(at) ?? {};
      p[k.param] = readParam(paramSpec(k.device, k.param)!, value);
      r.params.set(at, p);
    } else {
      const level = readNumber(SEND_SPEC, value);
      if (level > 0) r.sends[k.to] = level;
    }
  }
  return raw.map((r, n) => ({
    n,
    name: n === 0 ? "Master" : cleanText(r.fields.name, MIXER_FIELD_SPECS.name.max) || defaultMixerName(n),
    vol: readNumber(MIXER_FIELD_SPECS.vol, r.fields.vol),
    pan: readNumber(MIXER_FIELD_SPECS.pan, r.fields.pan),
    sep: readNumber(MIXER_FIELD_SPECS.sep, r.fields.sep),
    effects: Array.from({ length: FX_SLOTS }, (_, s): EffectSlot | null => {
      const device = r.slots.get(s);
      return device ? { device, params: r.params.get(`${s}.${device}`) ?? {}, ...(r.offs.has(s) ? { off: true as const } : {}) } : null;
    }),
    sends: r.sends,
  }));
}

const paramField = (device: string, param: string): FieldSpec => {
  const p = paramSpec(device, param)!;
  return { type: "real", min: p.min, max: p.max, def: p.def, step: p.step };
};

export const mixerRoot: RootSpec = {
  name: "mixer",
  observe: "flat",
  // Every key's absence is a default (volume 100 %, empty slot, no send).
  undoMayDelete: () => true,
  read: (map) => ({ mixer: readMixer(map) }),
  repair(map, { fix }) {
    for (const [key, value] of [...map.entries()]) {
      const k = parseMixerKey(key);
      if (!k || (k.kind === "field" && k.n === 0 && k.field === "name")) {
        map.delete(key);
        fix(`mixer.${key} removed`);
        continue;
      }
      const spec =
        k.kind === "field"
          ? MIXER_FIELD_SPECS[k.field]
          : k.kind === "slot"
            ? EFFECT_SLOT_SPEC
            : k.kind === "off"
              ? EFFECT_OFF_SPEC
              : k.kind === "send"
                ? SEND_SPEC
                : paramField(k.device, k.param);
      applyRepair(map, key, repairValue(spec, value), fix, `mixer.${key}`);
    }
  },
};
