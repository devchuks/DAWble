/**
 * Enforces docs/09-ui-design.md §10 "Words" and §11 tokens rule on every source file:
 * - no emoji, no exclamation marks in user-facing text, no flavour/marketing phrases;
 * - no raw colour values outside src/ui/tokens.css.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

const ROOT = join(__dirname, "..", "..");
const SCAN_DIRS = ["src", "shared"];
const EXTRA_FILES = ["index.html"];

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

const files = [
  ...SCAN_DIRS.flatMap((d) => walk(join(ROOT, d))),
  ...EXTRA_FILES.map((f) => join(ROOT, f)),
].filter((f) => /\.(tsx?|css|html)$/.test(f) && !f.endsWith(".test.ts"));

const read = (f: string) => readFileSync(f, "utf8");
const rel = (f: string) => relative(ROOT, f).replace(/\\/g, "/");

/** Every string literal, template text and JSX text in a file, found with the TS parser. */
function textLiterals(file: string): string[] {
  const source = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true);
  const out: string[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    )
      out.push(node.text);
    else if (ts.isJsxText(node) && node.text.trim()) out.push(node.text.trim());
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

const BANNED = [
  "oops",
  "whoops",
  "uh-oh",
  "uh oh",
  "hang tight",
  "awesome",
  "magic",
  "let's",
  "lets go",
  "yay",
  "woohoo",
  "unleash",
  "supercharge",
  "seamless",
  "effortless",
  "delightful",
  "elevate your",
  "vibe",
  "get creative",
  "happy producing",
  "built for",
];

describe("copy rules", () => {
  it("found source files to check", () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it.each(files.map((f) => [rel(f), f]))("%s has no emoji", (_name, file) => {
    expect(read(file).match(/\p{Extended_Pictographic}/gu) ?? []).toEqual([]);
  });

  it.each(files.map((f) => [rel(f), f]))("%s has no flavour phrases", (_name, file) => {
    const text = read(file).toLowerCase();
    // Whole words only: "oops" inside "loops" or the Web Audio name "loopStart" is not flavour text.
    const escaped = (phrase: string) => phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const found = (phrase: string) => new RegExp(`(^|[^a-z])${escaped(phrase)}s?($|[^a-z])`).test(text);
    expect(BANNED.filter(found)).toEqual([]);
  });

  it.each(files.filter((f) => /\.tsx?$/.test(f)).map((f) => [rel(f), f]))(
    "%s has no exclamation marks in strings or JSX text",
    (_name, file) => {
      expect(textLiterals(file).filter((t) => t.includes("!"))).toEqual([]);
    },
  );
});

describe("colour rules", () => {
  it.each(
    files.filter((f) => !f.endsWith("tokens.css")).map((f) => [rel(f), f]),
  )("%s uses tokens, not raw colours", (_name, file) => {
    const raw = read(file).match(/#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|lab|lch)\(/gi) ?? [];
    expect(raw).toEqual([]);
  });
});
