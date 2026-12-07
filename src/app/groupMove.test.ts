import { describe, expect, it } from "vitest";
import { groupLimit } from "./groupMove";

describe("moving a group", () => {
  it("stops the whole group at an edge, keeping its spacing", () => {
    // A run on ticks 0, 240, 480, 720 dragged two steps left stays where it is.
    expect(groupLimit(-480, [0, 240, 480, 720], 0, 3839)).toBe(0);
    // From 240 it can go one step left, no further.
    expect(groupLimit(-480, [240, 480], 0, 3839)).toBe(-240);
    // A chord up to pitch 125 can rise 2, not 5.
    expect(groupLimit(5, [60, 64, 67, 125], 0, 127)).toBe(2);
    // Inside the range, the move is unchanged.
    expect(groupLimit(12, [60, 64], 0, 127)).toBe(12);
    expect(groupLimit(7, [], 0, 10)).toBe(7);
  });
});
