/**
 * One stored value, described once: what kind it is, its range and default, and what the server
 * repair does with a bad one. The readers in `sanitize.ts`, the server repair and the field
 * tables in `specs.ts` all use these, so a value's rules are written in one place.
 * See docs/03-data-model.md#model-tables.
 */

export type FieldSpec =
  /** A whole number in range. */
  | { readonly type: "int"; readonly min: number; readonly max: number; readonly def: number; readonly bad?: "clamp" | "delete" }
  /** Any number in range, rounded to `step`. */
  | {
      readonly type: "real";
      readonly min: number;
      readonly max: number;
      readonly def: number;
      readonly step?: number;
      readonly bad?: "clamp" | "delete";
    }
  /** Plain text: control characters dropped, spaces collapsed, trimmed, at most `max` long, never empty. */
  | { readonly type: "text"; readonly max: number }
  /** An id that must match a pattern exactly (a sample's SHA-256); anything else is removed. */
  | { readonly type: "id"; readonly pattern: RegExp }
  /** One of a fixed list. */
  | { readonly type: "choice"; readonly options: readonly string[] }
  /** A time in ms since 1970 (bin times, creation times). */
  | { readonly type: "time" };

const isFiniteNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/**
 * At most `max` UTF-16 units of `s`, never cutting a character in two: a cut emoji became U+FFFD
 * in other copies, so copies of a name differed until a reload (cross-check finding 55).
 */
export function cutText(s: string, max: number): string {
  if (s.length <= max) return s;
  let out = "";
  for (const c of s) {
    if (out.length + c.length > max) break;
    out += c;
  }
  return out;
}

/** Text as DAWble stores it; "" when nothing usable is left. */
export function cleanText(v: unknown, max: number): string {
  if (typeof v !== "string") return "";
  const printable = [...v].filter((c) => c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127).join("");
  return cutText(printable.replace(/\s+/g, " ").trim(), max).trim();
}

/** A number field's value for local use: clamped and rounded, or the default if unusable. */
export function readNumber(spec: Extract<FieldSpec, { type: "int" | "real" }>, v: unknown): number {
  if (!isFiniteNumber(v)) return spec.def;
  const step = spec.type === "int" ? 1 : (spec.step ?? 0);
  const rounded = step ? Math.round(v / step) * step : v;
  // Round again after the division so 120.07 stays 120.07, not 120.07000000000001.
  return clamp(step && step < 1 ? Number(rounded.toFixed(Math.ceil(-Math.log10(step)))) : rounded, spec.min, spec.max);
}

/** Strict check of a stored value (what the server keeps as it is). */
export function isValidValue(spec: FieldSpec, v: unknown): boolean {
  switch (spec.type) {
    case "int":
      return Number.isInteger(v) && (v as number) >= spec.min && (v as number) <= spec.max;
    case "real":
      return isFiniteNumber(v) && readNumber(spec, v) === v;
    case "text":
      return typeof v === "string" && v !== "" && cleanText(v, spec.max) === v;
    case "choice":
      return spec.options.includes(v as string);
    case "id":
      return typeof v === "string" && spec.pattern.test(v);
    case "time":
      return isFiniteNumber(v) && v >= 0;
  }
}

/** What the server repair does with a stored value. */
export type Repair = { readonly action: "keep" } | { readonly action: "set"; readonly value: unknown } | { readonly action: "delete" };

export function repairValue(spec: FieldSpec, v: unknown): Repair {
  if (isValidValue(spec, v)) return { action: "keep" };
  switch (spec.type) {
    case "int":
    case "real":
      return (spec.bad ?? "clamp") === "clamp" ? { action: "set", value: readNumber(spec, v) } : { action: "delete" };
    case "text": {
      const clean = cleanText(v, spec.max);
      return clean ? { action: "set", value: clean } : { action: "delete" };
    }
    default:
      return { action: "delete" };
  }
}
