import { describe, expect, it } from "vitest";
import { paramSpec } from "../../shared/devices";
import { compView, delayView, eqView, gesturesFor, nearestDelayTime, reverbView } from "./effectGeometry";

const W = 300;
const H = 100;
/** An effect's settings: its defaults, with some changed. */
const params = (device: string, values: Record<string, number> = {}) => (id: string) => values[id] ?? paramSpec(device, id)!.def;

describe("dragging on the effect pictures", () => {
  it("EQ: the middle point moves frequency and gain together; the wheel narrows it; Alt+click resets it", () => {
    const p = params("eq", { midf: 1000, mid: 0, q: 1 });
    const v = eqView(W, H);
    const g = gesturesFor("eq", p, W, H, 120)!;
    const move = g.grab(v.x(1000) + 3, v.y(0) - 2)!;
    expect(move).not.toBeNull();
    const patch = move(v.x(4000), v.y(6));
    expect(patch.midf).toBeCloseTo(4000, -1);
    expect(patch.mid).toBeCloseTo(6, 1);
    expect(g.grab(v.x(1000), v.y(0) + 40)).toBeNull(); // nothing to grab there
    expect(g.wheel(v.x(1000), v.y(0), 1)).toEqual({ q: 1.1 }); // 1 × 1.15, to its 0.1 step
    // At its narrowest end a notch still moves it (0.3 × 1.15 would round back to 0.3).
    expect(gesturesFor("eq", params("eq", { q: 0.3 }), W, H, 120)!.wheel(v.x(1000), v.y(0), 1)).toEqual({ q: 0.4 });
    expect(g.wheel(v.x(5000), v.y(0) + 30, 1)).toBeNull();
    const changed = params("eq", { midf: 3000, mid: 9, q: 4 });
    const v2 = eqView(W, H);
    expect(gesturesFor("eq", changed, W, H, 120)!.reset(v2.x(3000), v2.y(9))).toEqual({ midf: 1000, mid: 0, q: 1 });
  });

  it("EQ: a cut only moves sideways, and stays inside its range", () => {
    const p = params("eq");
    const v = eqView(W, H);
    const move = gesturesFor("eq", p, W, H, 120)!.grab(v.x(20) + 2, v.y(0))!; // the low cut at 20 Hz
    expect(move(v.x(200), v.y(12))).toEqual({ lowcut: 200 });
    expect(move(W + 50, 0)).toEqual({ lowcut: 1000 }); // its top
  });

  it("Compressor: drag the line for the threshold, the curve right of it for the ratio, left of it for makeup", () => {
    const p = params("comp", { threshold: -20, ratio: 4, makeup: 0 });
    const v = compView(W, H);
    const g = gesturesFor("comp", p, W, H, 120)!;
    expect(g.grab(v.x(-20), 5)!(v.x(-30), 5)).toEqual({ threshold: -30 });
    // The curve's end at 0 dB in, dragged to -10 dB out: a 2:1 slope from -20.
    const ratio = g.grab(v.x(-5), v.y(-20 + 15 / 4))!;
    expect(ratio(0, v.y(-10))).toEqual({ ratio: 2 });
    const makeup = g.grab(v.x(-40), v.y(-40))!;
    expect(makeup(v.x(-40), v.y(-34))).toEqual({ makeup: 6 });
  });

  it("Delay: the first echo snaps to the nearest time option and sets the mix; a later echo sets the feedback", () => {
    expect(nearestDelayTime(0.5, 120)).toBe(3); // a quarter note at 120 BPM
    expect(nearestDelayTime(0.37, 120)).toBe(2); // nearest to a dotted eighth (0.375 s)
    expect(nearestDelayTime(0.34, 120)).toBe(7); // nearest to a quarter-note triplet (0.333 s)
    expect(nearestDelayTime(2.1, 120)).toBe(8); // a whole bar (2 s)
    expect(nearestDelayTime(0.27, 120)).toBe(1); // nearer an eighth (0.25 s)
    const p = params("delay", { time: 3, feedback: 50, mix: 40 });
    const v = delayView(W, H, 120);
    const g = gesturesFor("delay", p, W, H, 120)!;
    const first = g.grab(v.x(0.5), v.y(0.4))!;
    expect(first(v.x(0.25), v.y(0.6))).toEqual({ time: 1, mix: 60 });
    // The second echo (at 1 s, now 0.2) dragged to 0.1: half as loud again → 25 % feedback.
    const second = g.grab(v.x(1), v.y(0.2))!;
    expect(second(v.x(1), v.y(0.1))).toEqual({ feedback: 25 });
  });

  it("Reverb: drag the end for decay and the start for pre-delay, on a scale held still while dragging", () => {
    const p = params("reverb", { predelay: 0, decay: 2000, mix: 30 });
    const v = reverbView(W, H, 4);
    const g = gesturesFor("reverb", p, W, H, 120, 4)!;
    expect(g.grab(v.x(2), H / 2)!(v.x(3), H / 2)).toEqual({ decay: 3000 });
    expect(g.grab(v.x(0), H / 2)!(v.x(0.05), H / 2)).toEqual({ predelay: 50 });
    expect(g.grab(v.x(1), H / 2)!(v.x(1), 0)).toEqual({ mix: 80 }); // up half the height: 30 + 50 %
    expect(g.grab(v.x(1), H / 2)!(v.x(1), H * 2)).toEqual({ mix: 0 });
  });

  it("Saturation: up drives harder, by 100 % over the picture's height", () => {
    const g = gesturesFor("sat", params("sat", { drive: 30 }), W, H, 120)!;
    expect(g.grab(10, 60)!(10, 30)).toEqual({ drive: 60 });
    expect(g.grab(10, 60)!(10, H * 5)).toEqual({ drive: 0 });
  });

  it("Clipper: drag a dashed line for the ceiling, elsewhere up for more input; the wheel softens", () => {
    const p = params("clip", { gain: 0, ceiling: -6, soft: 50, output: 0 });
    const g = gesturesFor("clip", p, W, H, 120)!;
    const at = (level: number) => (0.5 - level / 2.4) * H;
    const ceiling = g.grab(10, at(10 ** (-6 / 20)))!;
    expect(ceiling(10, at(10 ** (-12 / 20)))).toEqual({ ceiling: -12 });
    expect(g.grab(10, at(0))!(10, at(0) - H / 2)).toEqual({ gain: 12 });
    expect(g.wheel(0, 0, 1)).toEqual({ soft: 60 });
  });
});
