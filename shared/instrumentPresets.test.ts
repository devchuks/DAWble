import { describe, expect, it } from "vitest";
import { INSTRUMENT_PRESETS, instrumentPresetValues } from "./instrumentPresets";
import { INSTRUMENTS, paramSpec } from "./devices";

describe("instrument presets", () => {
  it("name only real instruments and parameters, with values in range", () => {
    for (const [device, presets] of Object.entries(INSTRUMENT_PRESETS)) {
      expect(INSTRUMENTS.some((i) => i.id === device)).toBe(true);
      expect(new Set(presets.map((p) => p.name)).size).toBe(presets.length);
      for (const preset of presets) {
        const values = instrumentPresetValues(device, preset); // throws on an unknown parameter
        for (const [id, v] of Object.entries(values)) {
          const spec = paramSpec(device, id)!;
          expect(v, `${device} ${preset.name} ${id}`).toBeGreaterThanOrEqual(spec.min);
          expect(v, `${device} ${preset.name} ${id}`).toBeLessThanOrEqual(spec.max);
        }
      }
    }
  });

  it("the Synth has pads, plucks, leads, bells, brass and strings", () => {
    const names = INSTRUMENT_PRESETS.synth!.map((p) => p.name.toLowerCase()).join(" ");
    for (const kind of ["pad", "pluck", "lead", "bell", "brass", "strings"]) expect(names).toContain(kind);
  });
});
