/**
 * Cross-check finding 37: a local save that throws inside Yjs's update event froze every later
 * edit. With the guard, edits keep being observed and sent after a failed save.
 */
import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";

vi.mock("y-indexeddb", () => ({ IndexeddbPersistence: class {}, clearDocument: async () => undefined, storeState: async () => undefined }));
const { guardLocalSaves } = await import("./connect");

describe("a failed local save", () => {
  it("doesn't freeze the document: later edits are still observed and sent", () => {
    const doc = new Y.Doc();
    const throwing = { _storeUpdate: () => { throw new Error("The database connection is closing."); } };
    doc.on("update", throwing._storeUpdate);
    guardLocalSaves(doc, throwing as never);
    const sent: Uint8Array[] = [];
    doc.on("update", (u: Uint8Array) => sent.push(u));
    const seen: number[] = [];
    doc.getMap("m").observe(() => seen.push(doc.getMap("m").size));
    doc.getMap("m").set("a", 1);
    doc.getMap("m").set("b", 2);
    expect(seen).toEqual([1, 2]);
    expect(sent).toHaveLength(2);
  });

  it("without the guard, the same throw freezes it (why the guard exists)", () => {
    const doc = new Y.Doc();
    doc.on("update", () => {
      throw new Error("closed");
    });
    const seen: number[] = [];
    doc.getMap("m").observe(() => seen.push(doc.getMap("m").size));
    expect(() => doc.getMap("m").set("a", 1)).toThrow();
    try {
      doc.getMap("m").set("b", 2);
    } catch {
      /* the second edit may throw too */
    }
    expect(seen.length).toBeLessThan(2);
  });
});
