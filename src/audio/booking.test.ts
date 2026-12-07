import { describe, expect, it } from "vitest";
import { VOICE_CAP, voicesToSteal } from "./booking";

describe("voice cap (finding 15)", () => {
  it("a new note past the cap takes over the oldest voices, so at most the cap sound at once", () => {
    const sounding = Array.from({ length: 40 }, (_, i) => ({ start: (i * 7) % 40 }));
    const stolen = voicesToSteal(sounding);
    expect(stolen).toHaveLength(40 - VOICE_CAP + 1);
    expect(sounding.length - stolen.length + 1).toBe(VOICE_CAP);
    expect(Math.max(...stolen.map((v) => v.start))).toBeLessThan(Math.min(...sounding.filter((v) => !stolen.includes(v)).map((v) => v.start)));
  });

  it("under the cap nothing is taken", () => {
    expect(voicesToSteal(Array.from({ length: VOICE_CAP - 1 }, (_, i) => ({ start: i })))).toEqual([]);
  });
});
