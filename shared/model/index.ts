/**
 * Every root map of the shared project, in repair order (clips are checked after patterns, since
 * a clip needs its pattern). Repair, undo, the store and `readProject` read this list, so adding
 * a root is: write its file next to these, add it here, add its snapshot fields to
 * `ProjectSnapshot` in `doc.ts`. A test fails if a root is used but not listed.
 */
import type * as Y from "yjs";
import type { ProjectSnapshot } from "../doc";
import { metaRoot } from "./meta";
import { patternsRoot } from "./patterns";
import { channelsRoot } from "./channels";
import { tracksRoot } from "./tracks";
import { clipsRoot } from "./clips";
import { samplesRoot } from "./samples";
import { mixerRoot } from "./mixer";
import type { RootSpec } from "./root";

export const ROOT_SPECS: readonly RootSpec[] = [metaRoot, samplesRoot, patternsRoot, channelsRoot, tracksRoot, clipsRoot, mixerRoot];

export const ROOT_NAMES: ReadonlySet<string> = new Set(ROOT_SPECS.map((r) => r.name));

export const rootSpec = (name: string): RootSpec | undefined => ROOT_SPECS.find((r) => r.name === name);

/** The whole snapshot, read fresh from the document. */
export function readAllRoots(doc: Y.Doc): ProjectSnapshot {
  return Object.assign({}, ...ROOT_SPECS.map((r) => r.read(doc.getMap(r.name), undefined, "all"))) as ProjectSnapshot;
}

export type { CreationRule, ReferenceRule, RootSpec, RepairContext } from "./root";
export { REFERENCE_RULES } from "./references";
export { readProjectKey } from "./meta";
export { compareNoteEntries, notesOf, readPatternSnapshot } from "./patterns";
export { compareClipEntries, readClipEntries } from "./clips";
export { readSampleEntries, readSampleInfo, type SampleEntry } from "./samples";
