import { describe, expect, it } from "vitest";
import { edgeSpeed } from "./edgeScroll";

describe("edge scrolling while dragging (FL Studio: only past the edge)", () => {
  it("never scrolls while the pointer is inside the grid, even right at its edges", () => {
    for (const pos of [0, 1, 5, 40, 79, 80]) expect(edgeSpeed(pos, 80, 10)).toBe(0);
  });

  it("past an edge it scrolls that way, slowly at first, faster further out, never above the maximum", () => {
    expect(edgeSpeed(-1, 80, 10)).toBeLessThan(0);
    expect(edgeSpeed(81, 80, 10)).toBeGreaterThan(0);
    expect(Math.abs(edgeSpeed(-1, 80, 10))).toBeLessThan(1.5);
    expect(edgeSpeed(-40, 80, 10)).toBeLessThan(edgeSpeed(-1, 80, 10));
    expect(edgeSpeed(-1000, 80, 10)).toBe(-10);
    expect(edgeSpeed(5000, 80, 10)).toBe(10);
  });
});
