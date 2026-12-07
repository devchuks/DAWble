import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import * as awarenessProtocol from "y-protocols/awareness";
import { cleanName, fitPresence, PRESENCE_BUDGET, sanitizeAwarenessUpdate, sanitizePresence, type Presence } from "./presence";

const valid = {
  user: { id: "u_1", name: "Ada", color: "pr-magenta" },
  view: { patternId: "p1", ch: 4 },
  transport: { playing: true, patternId: "p1", song: false, bpm: 128, loopTicks: 3840, tick: 960 },
  hold: { patternId: "p1", noteIds: ["n1", "n2"] },
  drag: { patternId: "p1", ch: 4, notes: [{ id: "n1", tick: 240, pitch: 64, len: 240, vel: 90 }] },
  hover: { patternId: "p1", ch: 2, tick: 480, pitch: null },
  where: "pianoroll",
  pointer: { panel: "pianoroll", x: 1234.5, y: 60.25, patternId: "p1", ch: null },
  select: { patternId: "p1", noteIds: ["n1"] },
  link: { with: "u_2", state: "ask" },
  cue: { seq: 4, action: "play", patternId: "p1", song: false, tick: 0, at: 1_800_000_000_000, bpm: 140 },
  clipHold: { clipIds: ["c1"] },
  clipDrag: { clips: [{ id: "c1", pattern: "p1", track: 2, tick: 3840, len: 7680 }] },
  hb: 3,
};

describe("presence size", () => {
  const id = (i: number) => `n${String(i).padStart(20, "0")}`; // 21 characters, as nanoid's
  const big = (): Presence =>
    sanitizePresence({
      ...valid,
      hold: { patternId: "p1", noteIds: Array.from({ length: 256 }, (_, i) => id(i)) },
      select: { patternId: "p1", noteIds: Array.from({ length: 256 }, (_, i) => id(i)) },
      drag: { patternId: "p1", ch: 4, notes: Array.from({ length: 128 }, (_, i) => ({ id: id(i), tick: 12345, pitch: 64, len: 240, vel: 100 })) },
      clipHold: { clipIds: Array.from({ length: 256 }, (_, i) => id(i)) },
      clipDrag: { clips: Array.from({ length: 128 }, (_, i) => ({ id: id(i), pattern: "p1", track: 3, tick: 38400, len: 3840 })) },
    })!;

  it("the most a browser can hold, select and drag at once is trimmed to the budget, outlines first", () => {
    const full = big();
    expect(JSON.stringify(full).length).toBeGreaterThan(PRESENCE_BUDGET); // it would have been closed
    const fit = fitPresence(full);
    expect(JSON.stringify(fit).length).toBeLessThanOrEqual(PRESENCE_BUDGET);
    // Selection outlines can shrink; both edit locks stay intact.
    expect(fit.hold!.noteIds.length).toBe(256);
    expect(fit.clipHold).toEqual(full.clipHold);
    expect(fit.select?.noteIds.length ?? 0).toBeLessThan(256);
  });

  it("a normal presence is left exactly as it is", () => {
    expect(fitPresence(sanitizePresence(valid)!)).toEqual(sanitizePresence(valid));
  });

  it("keeps a large selection's channel hold through sanitising and fitting", () => {
    const hold = { patternId: "p1", ch: 4, noteIds: [] };
    expect(fitPresence(sanitizePresence({ ...big(), hold })!).hold).toEqual(hold);
    expect(sanitizePresence({ ...valid, hold: { ...hold, ch: -1 } })?.hold).not.toHaveProperty("ch");
  });
});

describe("presence sanitiser", () => {
  it("keeps where a partner is and their pointer, clamped to the panel's content", () => {
    const at = (pointer: unknown, where: unknown = "arrangement") => sanitizePresence({ ...valid, where, pointer })!;
    expect(at({ panel: "arrangement", x: 3840.123, y: 2.5 })).toMatchObject({
      where: "arrangement",
      pointer: { panel: "arrangement", x: 3840.12, y: 2.5, patternId: null, ch: null },
    });
    // Off the end of the song, below the last track, above the top pitch.
    expect(at({ panel: "arrangement", x: 1e15, y: 99 }).pointer).toMatchObject({ x: 512 * 3840, y: 16 });
    expect(at({ panel: "pianoroll", x: -5, y: 500, patternId: "p1" }).pointer).toMatchObject({ x: 0, y: 128 });
    // The Sequencer allows the name column (negative steps); a row needs its channel.
    expect(at({ panel: "sequencer", x: -100, y: 0.5, ch: 3, patternId: "p1" }).pointer).toEqual({ panel: "sequencer", x: -16, y: 0.5, patternId: "p1", ch: 3 });
    expect(at({ panel: "sequencer", x: 2, y: 0.5 }).pointer).toBeNull();
    expect(at({ panel: "pianoroll", x: 2, y: 60 }).pointer).toBeNull();
    expect(at({ panel: "mixer", x: 40, y: -1, ch: 3 }).pointer).toEqual({ panel: "mixer", x: 17, y: 0, patternId: null, ch: null });
    // Unknown panels, and pointers that are not objects.
    expect(at({ panel: "settings", x: 1, y: 1 }, "settings")).toMatchObject({ where: "settings", pointer: null });
    expect(at("x", "<script>")).toMatchObject({ where: null, pointer: null });
    expect(at({ panel: "arrangement", x: "1", y: NaN }).pointer).toMatchObject({ x: 0, y: 0 });
  });

  it("clamps partners' clip drags and drops bad clip ids", () => {
    const p = sanitizePresence({
      ...valid,
      clipHold: { clipIds: ["ok", "<bad>", 7] },
      clipDrag: { clips: [{ id: "c1", pattern: "p1", track: 99, tick: -4, len: 1e12 }, { id: "x", pattern: "../p" }] },
    })!;
    expect(p.clipHold).toEqual({ clipIds: ["ok"] });
    expect(p.clipDrag!.clips).toEqual([{ id: "c1", pattern: "p1", track: 15, tick: 0, len: 512 * 3840 }]);
    expect(sanitizePresence({ ...valid, clipHold: "x", clipDrag: [1] })).toMatchObject({ clipHold: null, clipDrag: null });
  });

  it("keeps a valid presence exactly", () => {
    expect(sanitizePresence(valid)).toEqual(valid);
  });

  it("strips unknown fields, clamps numbers and rejects bad ids", () => {
    const p = sanitizePresence({
      ...valid,
      evil: "<img onerror=x>",
      user: { ...valid.user, name: "  A\u0007da   Lovelace  ".repeat(3), color: "red", admin: true },
      transport: { ...valid.transport, bpm: 1e9, tick: -5 },
      hold: { patternId: "p1", noteIds: ["ok", "../bad", 5] },
    })!;
    expect(p).not.toHaveProperty("evil");
    expect(p.user).toEqual({ id: "u_1", name: cleanName("  Ada   Lovelace  ".repeat(3)), color: "pr-cyan" });
    expect(p.user.name.length).toBeLessThanOrEqual(32);
    expect(p.transport).toMatchObject({ bpm: 240, tick: 0 });
    expect(p.hold?.noteIds).toEqual(["ok"]);
  });

  it("rejects unknown play-together states and actions, and clamps cue numbers", () => {
    const p = sanitizePresence({
      ...valid,
      link: { with: "u_2", state: "force" },
      cue: { ...valid.cue, action: "delete", bpm: 9000 },
      hover: { patternId: "p1", ch: -3, tick: 0, pitch: 60 },
    })!;
    expect(p.link).toBeNull();
    expect(p.cue).toBeNull();
    expect(p.hover).toBeNull();
    expect(sanitizePresence({ ...valid, cue: { ...valid.cue, bpm: 9000, tick: -1 } })!.cue).toMatchObject({ bpm: 240, tick: 0 });
  });

  it("maps colour names from before the palette change", () => {
    expect(sanitizePresence({ ...valid, user: { ...valid.user, color: "pr-mint" } })!.user.color).toBe("pr-green");
  });

  it("returns null without a usable user id", () => {
    expect(sanitizePresence({ user: { id: "has spaces" } })).toBeNull();
    expect(sanitizePresence("x")).toBeNull();
  });

  it("rewrites a real awareness update with sanitised states", () => {
    const doc = new Y.Doc();
    const awareness = new awarenessProtocol.Awareness(doc);
    awareness.setLocalState({ ...valid, junk: "x".repeat(500) });
    const update = awarenessProtocol.encodeAwarenessUpdate(awareness, [doc.clientID]);
    const cleaned = sanitizeAwarenessUpdate(update)!;
    const other = new awarenessProtocol.Awareness(new Y.Doc());
    awarenessProtocol.applyAwarenessUpdate(other, cleaned, null);
    expect(other.getStates().get(doc.clientID)).toEqual(valid);
    expect(sanitizeAwarenessUpdate(new Uint8Array([200, 1, 2]))).toBeNull();
  });
});
