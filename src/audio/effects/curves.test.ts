import { describe, expect, it } from "vitest";
import { biquadDb, clipOut, clipShape, compOutDb, delayTail, delayTaps, eqDb, reverbLevel, satOut, satShape } from "./curves";

const params = (values: Record<string, number>) => (id: string) => values[id]!;
const FLAT_EQ = { lowcut: 20, lowf: 120, low: 0, midf: 1000, mid: 0, q: 1, highf: 8000, high: 0, highcut: 20000 };

describe("effect curves", () => {
  it("biquads: a bell is its gain at its centre, a shelf its gain far below it, a cut falls away", () => {
    expect(biquadDb("peaking", 1000, 1, 6, 1000, 48000)).toBeCloseTo(6, 6);
    expect(biquadDb("peaking", 1000, 1, 6, 20, 48000)).toBeCloseTo(0, 1);
    expect(biquadDb("lowshelf", 200, 1, -9, 20, 48000)).toBeCloseTo(-9, 1);
    expect(biquadDb("lowshelf", 200, 1, -9, 10000, 48000)).toBeCloseTo(0, 1);
    expect(biquadDb("highpass", 1000, 1, 0, 100, 48000)).toBeLessThan(-35); // 12 dB an octave, ~3.3 octaves down
    expect(biquadDb("highpass", 1000, 1, 0, 10000, 48000)).toBeCloseTo(0, 1);
    // Q is in dB for the cuts: Q 1 gives a 1 dB bump at the corner.
    expect(biquadDb("lowpass", 1000, 1, 0, 1000, 48000)).toBeCloseTo(1, 1);
  });

  it("the EQ is flat in the middle at its defaults; a mid boost shows at its frequency", () => {
    expect(eqDb(params(FLAT_EQ), 1000)).toBeCloseTo(0, 0);
    expect(eqDb(params({ ...FLAT_EQ, mid: 12, midf: 2000 }), 2000)).toBeCloseTo(12, 0);
  });

  it("the compressor: unchanged well below the threshold, ratio above it, plus makeup", () => {
    const p = params({ threshold: -20, ratio: 4, makeup: 3 });
    expect(compOutDb(p, -40)).toBe(-37);
    expect(compOutDb(p, 0)).toBe(-20 + 20 / 4 + 3);
    // Smooth through the knee: no jumps between steps of 0.5 dB.
    for (let x = -26; x < -14; x += 0.5) expect(Math.abs(compOutDb(p, x + 0.5) - compOutDb(p, x))).toBeLessThan(0.51);
  });

  it("the delay's echoes come every step, each quieter by the feedback, until inaudible", () => {
    const taps = delayTaps(params({ time: 3, feedback: 50, mix: 40 }), 120); // a 1/4 note at 120 BPM
    expect(taps[0]).toEqual({ at: 0.5, level: 0.4 });
    expect(taps[1]).toEqual({ at: 1, level: 0.2 });
    expect(taps.at(-1)!.level).toBeGreaterThan(0.004);
    expect(taps.length).toBe(7);
    expect(delayTaps(params({ time: 3, feedback: 0, mix: 40 }), 120)).toHaveLength(1);
  });

  it("the reverb is silent for its pre-delay, then falls to -60 dB over its decay", () => {
    const p = params({ predelay: 20, decay: 2000, mix: 100 });
    expect(reverbLevel(p, 0.01)).toBe(0);
    expect(reverbLevel(p, 0.02)).toBe(1);
    expect(20 * Math.log10(reverbLevel(p, 2.02))).toBeCloseTo(-60, 0);
  });

  it("saturation is odd and rounded: silence stays silence, peaks flatten as the drive rises", () => {
    const gentle = params({ drive: 0, output: 0 });
    const hard = params({ drive: 100, output: 0 });
    expect(satOut(hard, 0)).toBe(0);
    expect(satOut(hard, -0.5)).toBeCloseTo(-satOut(hard, 0.5), 10);
    // More drive: a quiet input comes out relatively louder against the peak (more squashed).
    expect(satOut(hard, 0.25) / satOut(hard, 1)).toBeGreaterThan(satOut(gentle, 0.25) / satOut(gentle, 1));
  });

  it("the clipper: untouched below its knee, never past its ceiling; softness 0 is a hard clip", () => {
    expect(clipShape(0.3, 0.5, 0)).toBe(0.3);
    expect(clipShape(0.9, 0.5, 0)).toBe(0.5);
    expect(clipShape(-0.9, 0.5, 0)).toBe(-0.5);
    // Soft: bends from 10 % of the ceiling (at full softness) and creeps up to it, never over.
    expect(clipShape(0.04, 0.5, 100)).toBe(0.04);
    for (const x of [0.1, 0.3, 0.5, 1, 4, 16]) {
      expect(clipShape(x, 0.5, 100)).toBeLessThanOrEqual(0.5);
      expect(clipShape(x, 0.5, 100)).toBeLessThanOrEqual(x);
    }
    expect(clipShape(16, 0.5, 100)).toBeCloseTo(0.5, 6);
    // Input +6 dB into a -6 dB ceiling, output 0: a full-scale input comes out at the ceiling.
    const p = (id: string) => ({ gain: 6, ceiling: -6, soft: 0, output: 0 })[id]!;
    expect(clipOut(p, 1)).toBeCloseTo(10 ** (-6 / 20), 6);
    expect(clipOut(p, 0.1)).toBeCloseTo(0.1 * 10 ** (6 / 20), 6);
  });
});

describe("30 Nov 2026 effect changes", () => {
  const p = (values: Record<string, number>) => (id: string) => values[id] ?? 0;

  it("a delay rings until its echoes fall below -60 dB (exports used to stop at 2 s)", () => {
    // A quarter note at 120 BPM is 0.5 s; at 50 % each echo is 6 dB quieter: 10 echoes to -60 dB.
    expect(delayTail(p({ time: 3, feedback: 50 }), 120)).toBeCloseTo(0.5 * (Math.log(0.001) / Math.log(0.5) + 1), 3);
    expect(delayTail(p({ time: 3, feedback: 0 }), 120)).toBe(0.5);
    expect(delayTail(p({ time: 3, feedback: 100 }), 120)).toBe(20);
  });

  it("each saturation shape passes 1 as 1, and bends smoothly past it (no corner at full scale)", () => {
    for (const shape of [0, 1, 2]) for (const k of [0.5, 2, 6.5]) expect(satShape(shape, k, 1)).toBeCloseTo(1, 6);
    // Tube and Tape keep rising past 1: driven peaks round off instead of hitting a wall.
    for (const shape of [0, 1]) expect(satShape(shape, 2, 1.5)).toBeGreaterThan(satShape(shape, 2, 1.2));
    expect(satShape(2, 2, 3)).toBe(1); // Hard is flat at the top
  });

  it("the EQ's cuts are flat Butterworth filters, 12/24/48 dB per octave", () => {
    const at = (slope: number, hz: number) => eqDb(p({ ...FLAT_EQ, lowcut: 200, slope }), hz);
    expect(at(0, 200)).toBeCloseTo(-3, 0); // -3 dB at the corner, no bump above it
    expect(Math.max(...[250, 300, 400, 600].map((hz) => at(0, hz)))).toBeLessThan(0.01);
    expect(at(1, 200)).toBeCloseTo(-6, 0);
    expect(at(2, 200)).toBeCloseTo(-12, 0);
    // An octave below the corner: about 12, 24 and 48 dB down.
    expect(at(0, 100)).toBeCloseTo(-12.3, 0);
    expect(at(2, 100)).toBeLessThan(-45);
  });
});
