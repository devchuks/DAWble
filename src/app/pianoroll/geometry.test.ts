import { snapToScale } from "./geometry";
import { describe, expect, it } from "vitest";
import { BAR_TICKS, PPQ, STEP_TICKS } from "../../../shared/schema";
import { LINE_SNAP_PX, MIN_LINE_PX, SNAPS, gridUnit, lineUnit, resolveSnap, snapEdgeDelta } from "./geometry";

const snap = (label: string) => SNAPS.find((s) => s.label === label)!.ticks;

describe("Piano Roll grid lines", () => {
  it("follow the snap when there is room: 1/3 step gives triplet lines", () => {
    expect(gridUnit(snap("1/3 step"), 1)).toBe(STEP_TICKS / 3);
    expect(gridUnit(snap("1/6 beat"), 1)).toBe(PPQ / 6);
    expect(gridUnit(snap("1/2 beat"), 1)).toBe(PPQ / 2);
  });

  it("show the snap itself for Beat and Bar (the grid shows where things land); steps for (none)", () => {
    expect(gridUnit(snap("(none)"), 1)).toBe(STEP_TICKS);
    expect(gridUnit(snap("Beat"), 1)).toBe(PPQ);
    expect(gridUnit(snap("Bar"), 1)).toBe(BAR_TICKS);
  });

  it("drop the finest lines first when zoomed out, never closer than the minimum, always lining up with the snap", () => {
    for (const { ticks } of SNAPS)
      for (const px of [0.0005, 0.002, 0.01, 0.03, 0.1, 0.3, 1, 3]) {
        const s = resolveSnap(ticks, px);
        const unit = gridUnit(s, px);
        expect(unit * px).toBeGreaterThanOrEqual(MIN_LINE_PX);
        if (s > 1) expect(unit % s).toBe(0);
      }
    expect(gridUnit(snap("1/6 step"), 0.03)).toBe(STEP_TICKS); // 40 ticks = 1.2 px: too fine; steps (7.2 px) remain
    expect(gridUnit(snap("1/6 step"), 0.01)).toBe(PPQ); // steps 2.4 px: too fine; beats remain
  });

  it("FL's snap names are all present: Line first (the default), then (none), finest to coarsest", () => {
    expect(SNAPS.map((s) => s.label)).toEqual(["Line", "(none)", "1/6 step", "1/4 step", "1/3 step", "1/2 step", "Step", "1/6 beat", "1/3 beat", "1/2 beat", "Beat", "Bar"]);
  });

  it("Line snap is the finest musical line at least LINE_SNAP_PX apart, and the grid draws exactly that", () => {
    for (const px of [0.0005, 0.003, 0.01, 0.05, 0.2, 1]) {
      const s = resolveSnap(snap("Line"), px);
      expect(s).toBe(lineUnit(px));
      expect(s * px).toBeGreaterThanOrEqual(LINE_SNAP_PX);
      expect(gridUnit(s, px)).toBe(s);
    }
    expect(lineUnit(BAR_TICKS === 3840 ? 48 / 3840 : 0)).toBe(PPQ); // the Arrangement's default zoom: beats
    expect(resolveSnap(snap("Step"), 0.001)).toBe(STEP_TICKS); // a chosen size stays as chosen
    expect(lineUnit(57 / STEP_TICKS)).toBe(STEP_TICKS); // the Piano Roll's default zoom: steps, not quarter steps
    expect(lineUnit(120 / STEP_TICKS)).toBe(STEP_TICKS / 2); // zoomed well in: half steps
  });

  it("dragging lands the item's edge on the grid, even when it started off the grid", () => {
    expect(snapEdgeDelta(0, 130, STEP_TICKS)).toBe(240); // past half a step: one step
    expect(snapEdgeDelta(0, 100, STEP_TICKS)).toBe(0);
    expect(snapEdgeDelta(37, 0, STEP_TICKS)).toBe(-37); // an off-grid note snaps back onto the grid
    expect(snapEdgeDelta(37 + 240, 300, STEP_TICKS)).toBe(480 - 277);
  });
});

describe("row shading", () => {
  it("is plain with no key; with A minor, A is the root and C# is outside", async () => {
    const { rowKind } = await import("./draw");
    expect(rowKind(61, null)).toBe("plain");
    const aMinor = { root: 9, scale: "minor" as const };
    expect(rowKind(57, aMinor)).toBe("root"); // A3 (FL: A4)
    expect(rowKind(60, aMinor)).toBe("in"); // C
    expect(rowKind(61, aMinor)).toBe("out"); // C#
  });
});

describe("snap to scale", () => {
  const cMajor = { root: 0, scale: "major" } as const;
  const aMinor = { root: 9, scale: "minor" } as const;

  it("notes in the key stay; others go to the nearest note in it (a tie goes down)", () => {
    expect(snapToScale(60, cMajor)).toBe(60); // C
    expect(snapToScale(61, cMajor)).toBe(60); // C# between C and D: down
    expect(snapToScale(66, cMajor)).toBe(65); // F# between F and G: down
    expect(snapToScale(70, cMajor)).toBe(69); // A# between A and B: down
    expect(snapToScale(70, aMinor)).toBe(69);
    expect(snapToScale(68, aMinor)).toBe(67); // G# isn't in natural minor: G
  });

  it("without a key nothing moves; the ends of the range are respected", () => {
    expect(snapToScale(61, null)).toBe(61);
    expect(snapToScale(0, { root: 2, scale: "major" })).toBe(1); // C is not in D major; below 0 there is nothing, so C#
    expect(snapToScale(127, cMajor)).toBe(127);
  });
});
