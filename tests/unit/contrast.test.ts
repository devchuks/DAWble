/**
 * Contrast targets from docs/09-ui-design.md §4, checked against the real token values.
 * WCAG ratio for non-text graphics (1.4.11: >= 3:1); APCA Lc for text.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { converter, differenceCiede2000, wcagContrast } from "culori";
import { PRESENCE_COLORS } from "../../shared/presence";
import { APCAcontrast, sRGBtoY } from "apca-w3";

const css = readFileSync(join(__dirname, "..", "..", "src", "ui", "tokens.css"), "utf8");
/** Colour tokens declared in one CSS block: `oklch(…)` values, or `var(--other)` references. */
const declared = (block: string) =>
  new Map(
    [...block.matchAll(/--([\w-]+):\s*(oklch\([^)]*\)|var\(--[\w-]+\))/g)].map(
      ([, name, value]) => [name!, value!] as const,
    ),
  );
const blockAfter = (selector: string) => {
  const start = css.indexOf(selector);
  if (start < 0) throw new Error(`${selector} missing from tokens.css`);
  return css.slice(start, css.indexOf("\n}", start));
};
const dark = declared(blockAfter(":root {"));
/** Each other theme overrides some tokens; everything else is shared with the default (dark). */
const over = (name: string) => new Map([...dark, ...declared(blockAfter(`:root[data-theme="${name}"] {`))]);
const THEMES = {
  dark,
  light: over("light"),
  slate: over("slate"),
  graphite: over("graphite"),
  midnight: over("midnight"),
} as const;
let tokens: Map<string, string> = dark;
const toRgb = converter("rgb");

function color(name: string): string {
  const value = tokens.get(name);
  if (!value) throw new Error(`token --${name} missing`);
  const ref = /^var\(--([\w-]+)\)$/.exec(value);
  return ref ? color(ref[1]!) : value;
}

/** Absolute APCA Lc of text on a background, clamped to sRGB. */
function apca(text: string, bg: string): number {
  const y = (name: string) => {
    const c = toRgb(color(name));
    if (!c) throw new Error(`token --${name} is not a colour`);
    const ch = (v: number | undefined) => Math.round(Math.min(1, Math.max(0, v ?? 0)) * 255);
    return sRGBtoY([ch(c.r), ch(c.g), ch(c.b)]);
  };
  return Math.abs(APCAcontrast(y(text), y(bg)));
}
const wcag = (a: string, b: string) => wcagContrast(color(a), color(b));

const CHANNELS = Array.from({ length: 12 }, (_, i) => `ch-${i}`);
const PRESENCE = [...PRESENCE_COLORS];

describe.each(Object.keys(THEMES) as (keyof typeof THEMES)[])("%s theme", (theme) => {
  beforeAll(() => {
    tokens = THEMES[theme];
  });

  describe("text contrast (APCA Lc)", () => {
    it.each([
      ["n11", "n2", 75, "normal text on panels"],
      ["n11", "n1", 75, "normal text on the app background"],
      ["n11", "n3", 75, "text in inputs"],
      ["n10", "n2", 60, "dim labels"],
      ["n12", "n1", 90, "readouts and strong text"],
      ["n8", "n2", 30, "disabled text"],
    ])("%s on %s ≥ Lc %i (%s)", (text, bg, min) => {
      expect(apca(text, bg)).toBeGreaterThanOrEqual(min);
    });
  });

  describe("graphics contrast (WCAG 1.4.11, ≥ 3:1)", () => {
    it("unlit steps are visible against the panel through their edge", () => {
      expect(wcag("step-edge", "n2")).toBeGreaterThanOrEqual(3);
    });

    it("beat groups are distinguishable from each other", () => {
      expect(wcag("step-off-alt", "step-off")).toBeGreaterThanOrEqual(1.2);
    });

    it.each(CHANNELS)("lit %s steps stand apart from unlit steps and the panel", (ch) => {
      expect(wcag(ch, "step-off")).toBeGreaterThanOrEqual(3);
      expect(wcag(ch, "step-off-alt")).toBeGreaterThanOrEqual(3);
      expect(wcag(ch, "n2")).toBeGreaterThanOrEqual(3);
    });

    it.each(CHANNELS)("dark note labels are readable on %s fills (APCA ≥ Lc 60)", (ch) => {
      expect(apca("n1", ch)).toBeGreaterThanOrEqual(60);
    });

    it.each([...PRESENCE, "signal-now", "signal-record", "signal-warn", "n12", "select"])(
      "%s is visible as a stroke on the panel",
      (name) => {
        expect(wcag(name, "n2")).toBeGreaterThanOrEqual(3);
      },
    );

    // Two people must never be confused: ΔE2000 of 20+ reads as clearly different colours.
    it("every pair of presence colours is clearly different (ΔE2000 ≥ 20)", () => {
      const delta = differenceCiede2000();
      for (const a of PRESENCE)
        for (const b of PRESENCE)
          if (a < b) expect(delta(color(a), color(b)), `${a} vs ${b}`).toBeGreaterThanOrEqual(20);
    });

    // Hairlines are decorative, so WCAG sets no minimum. APCA can't judge them either: it rounds
    // low dark-on-dark contrast down to Lc 0. A 1.5:1 ratio keeps them faint but visible.
    it("hairlines are faint but visible (≥ 1.5:1), bar lines stronger (≥ 2:1)", () => {
      expect(wcag("n6", "n2")).toBeGreaterThanOrEqual(1.5);
      expect(wcag("n7", "n2")).toBeGreaterThanOrEqual(2);
    });
  });

  it("piano key labels are readable on their keys (APCA ≥ Lc 60)", () => {
    expect(apca("key-white-text", "key-white")).toBeGreaterThanOrEqual(60);
    expect(apca("key-black-text", "key-black")).toBeGreaterThanOrEqual(60);
  });
});
