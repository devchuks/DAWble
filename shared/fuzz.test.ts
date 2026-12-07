/**
 * Random-edit convergence test. Three peers run random DAWble commands (plus undo/redo,
 * partial delivery, disconnects) and must end identical AND valid.
 * On failure fast-check prints a seed and path; rerun with `fc.assert(..., { seed, path })`.
 */
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import * as Y from "yjs";
import { action, run } from "./test/fuzzActions";
import { canonicalJson, getChannels, getClips, getMeta, getNotes, getPatterns, getTracks, readProject } from "./doc";
import { BPM_MAX, BPM_MIN, LENGTH_STEPS } from "./schema";
import { isValidChannelValue, isValidClip, isValidNote, isValidTrackName, parseChannelKey, parseTrackKey } from "./sanitize";

/** Checks the raw stored values, not the clamped reads, so invalid writes can't hide. */
export function assertValidDoc(doc: Y.Doc) {
  const bpm = getMeta(doc).get("bpm");
  expect(typeof bpm === "number" && bpm >= BPM_MIN && bpm <= BPM_MAX).toBe(true);
  for (const value of getPatterns(doc).values()) {
    expect(value).toBeInstanceOf(Y.Map);
    const pattern = value as Y.Map<unknown>;
    expect(LENGTH_STEPS).toContain(pattern.get("lengthSteps"));
    for (const note of getNotes(pattern)!.values()) expect(isValidNote(note)).toBe(true);
  }
  for (const [key, value] of getChannels(doc).entries()) {
    const parsed = parseChannelKey(key);
    expect(parsed).not.toBeNull();
    expect(isValidChannelValue(parsed![1], value)).toBe(true);
  }
  for (const clip of getClips(doc).values()) expect(isValidClip(clip)).toBe(true);
  for (const [key, name] of getTracks(doc).entries()) {
    expect(parseTrackKey(key)).not.toBeNull();
    expect(isValidTrackName(name)).toBe(true);
  }
}

describe("random edits converge", () => {
  it("three peers always end identical and valid", () => {
    fc.assert(
      // size "max": without it fast-check caps arrays at ~10 items, far too short to find races.
      fc.property(fc.array(action, { minLength: 20, maxLength: 120, size: "max" }), (actions) => {
        const net = run(actions);
        const reference = canonicalJson(readProject(net.peer(0).doc));
        for (const p of net.peers) {
          expect(canonicalJson(readProject(p.doc))).toBe(reference);
          assertValidDoc(p.doc);
        }
      }),
      { numRuns: 300 },
    );
  });
});
