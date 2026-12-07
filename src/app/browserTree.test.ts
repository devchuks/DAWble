import { describe, expect, it } from "vitest";
import { buildTree, isOpen } from "./browserTree";

describe("sound browser tree", () => {
  const paths = ["Drums/808s/808 10.wav", "Drums/808s/808 2.wav", "Drums/Kick long.wav", "Drums/Kick.wav", "Pad.wav", "FX//Rise.wav", ""];
  const tree = buildTree("Samples", "dir", paths, (p) => p);

  it("nests folders by path, folders and files in reading order, with counts", () => {
    expect(tree.count).toBe(6); // the empty path is skipped
    expect(tree.folders.map((f) => f.name)).toEqual(["Drums", "FX"]);
    expect(tree.files.map((f) => f.name)).toEqual(["Pad.wav"]);
    const drums = tree.folders[0]!;
    expect(drums).toMatchObject({ key: "dir/Drums", depth: 1, count: 4 });
    expect(drums.files.map((f) => f.key)).toEqual(["dir/Drums/Kick.wav", "dir/Drums/Kick long.wav"]);
    expect(drums.folders[0]!.files.map((f) => f.name)).toEqual(["808 2.wav", "808 10.wav"]); // 2 before 10
    expect(tree.folders[1]!.files[0]).toMatchObject({ key: "dir/FX/Rise.wav", item: "FX//Rise.wav" });
  });

  it("folders open to a depth unless you chose; searching opens them all", () => {
    const deep = tree.folders[0]!.folders[0]!; // depth 2
    expect(isOpen(new Map(), tree.folders[0]!, false, 1)).toBe(true);
    expect(isOpen(new Map(), deep, false, 1)).toBe(false);
    expect(isOpen(new Map([[deep.key, true]]), deep, false, 1)).toBe(true);
    expect(isOpen(new Map([[tree.folders[0]!.key, false]]), tree.folders[0]!, false, 1)).toBe(false);
    expect(isOpen(new Map([[deep.key, false]]), deep, true, 1)).toBe(true);
  });
});
