import { describe, expect, it } from "vitest";
import { isValidNote, readBpm, readNote, readPatternName } from "./sanitize";
import { MAX_PATTERN_TICKS } from "./schema";

describe("sanitize", () => {
  it("clamps and rounds BPM, falling back on garbage", () => {
    expect(readBpm(9000)).toBe(240);
    expect(readBpm(12)).toBe(40);
    expect(readBpm(128.4567)).toBe(128.46);
    expect(readBpm(Number.NaN)).toBe(120);
    expect(readBpm("fast")).toBe(120);
  });

  it("clamps note fields and rejects non-notes", () => {
    expect(readNote({ ch: 0, tick: -5, len: 0, pitch: 300, vel: 0 })).toEqual({
      ch: 0,
      tick: 0,
      len: 1,
      pitch: 127,
      vel: 1,
    });
    expect(readNote({ ch: -1, tick: 0, len: 1, pitch: 60, vel: 100 })).toBeNull();
    expect(readNote({ ch: 1.5, tick: 0, len: 1, pitch: 60, vel: 100 })).toBeNull();
    expect(readNote({ ch: 2 ** 31, tick: 0, len: 1, pitch: 60, vel: 100 })).toBeNull();
    // Added channels have large ids (27 Nov 2026), so any whole number up to 2^31 - 1 is a channel.
    expect(readNote({ ch: 123456, tick: 0, len: 1, pitch: 60, vel: 100 })).not.toBeNull();
    expect(readNote({ ch: 0, tick: Infinity, len: 1, pitch: 60, vel: 100 })).toBeNull();
    expect(readNote("<script>")).toBeNull();
    expect(readNote({ ch: 0, tick: MAX_PATTERN_TICKS - 1, len: 9999, pitch: 60, vel: 100 })?.len).toBe(1);
  });

  it("strict validation rejects extra fields and fractions", () => {
    expect(isValidNote({ ch: 1, tick: 240, len: 240, pitch: 60, vel: 100 })).toBe(true);
    expect(isValidNote({ ch: 1, tick: 240.5, len: 240, pitch: 60, vel: 100 })).toBe(false);
    expect(isValidNote({ ch: 1, tick: 240, len: 240, pitch: 60, vel: 100, x: 1 })).toBe(false);
  });

  it("trims and caps pattern names", () => {
    expect(readPatternName("   ")).toBe("Pattern");
    expect(readPatternName("a".repeat(100))).toHaveLength(64);
    expect(readPatternName(42, "Fallback")).toBe("Fallback");
  });
});

describe("names are cut by whole characters (finding 55)", () => {
  it("an emoji at the limit is left out, not cut in two, so every copy of the name is the same", async () => {
    const { cleanText, cutText } = await import("./model/fields");
    const name = "a".repeat(63) + "🎹";
    const cut = cleanText(name, 64);
    expect(cut).toBe("a".repeat(63));
    expect(cutText("🎹🎹", 3)).toBe("🎹");
    // A round trip through UTF-8 (as Yjs stores it) gives the same text back.
    expect(new TextDecoder().decode(new TextEncoder().encode(cleanText("x".repeat(62) + "🎹🎹", 64)))).toBe("x".repeat(62) + "🎹");
  });
});
