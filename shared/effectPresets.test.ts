import { describe, expect, it } from "vitest";
import { EFFECT_PRESETS, presetValues } from "./effectPresets";
import { EFFECT_SPECS, paramSpec, readParam } from "./devices";

describe("effect presets", () => {
  it("every effect has presets, and every preset names real parameters within their ranges", () => {
    for (const e of EFFECT_SPECS) {
      expect(EFFECT_PRESETS[e.id]?.length ?? 0).toBeGreaterThan(2);
      for (const preset of EFFECT_PRESETS[e.id]!) {
        const values = presetValues(e.id, preset);
        for (const [id, v] of Object.entries(values)) expect(readParam(paramSpec(e.id, id)!, v)).toBe(v);
      }
    }
  });
  it("a preset sets every parameter: the rest go back to their defaults", () => {
    const flat = presetValues("eq", EFFECT_PRESETS.eq![0]!);
    expect(flat).toMatchObject({ low: 0, mid: 0, high: 0, lowcut: 20, highcut: 20000 });
  });
});
