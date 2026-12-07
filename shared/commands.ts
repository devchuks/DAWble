/**
 * Every edit to a project, as a named function. The commands live by area in `commands/`; this
 * file joins them.
 *
 * Rules (docs/03-data-model.md#rules-for-writing):
 * - Each command is exactly one transaction with a local origin: one network message, one undo
 *   step. The origin carries the label shown after undo ("Undid: Move notes"). Commands open it
 *   through `ctx.transact`; nothing outside `shared/` calls `doc.transact` (a lint rule checks).
 * - Read the current value, change only what moved, skip the write if nothing changed.
 * - Notes are immutable JSON values; never mutate an object returned by `get()`.
 * - Never write a field and delete the same thing in one transaction.
 */
import type * as Y from "yjs";
import { createContext } from "./commands/context";
import { projectCommands } from "./commands/project";
import { patternsCommands } from "./commands/patterns";
import { notesCommands } from "./commands/notes";
import { channelsCommands } from "./commands/channels";
import { clipsCommands } from "./commands/clips";
import { samplesCommands } from "./commands/samples";
import { mixerCommands } from "./commands/mixer";
import type { CommandOptions } from "./commands/types";

export type { ClipPatch, CommandOptions, NoteInput, NotePatch } from "./commands/types";
export { nameFromFile, type NewSample } from "./commands/samples";

export function createCommands(doc: Y.Doc, options: CommandOptions = {}) {
  const ctx = createContext(doc, options);
  const channels = channelsCommands(ctx);
  return {
    ...projectCommands(ctx),
    ...patternsCommands(ctx),
    ...notesCommands(ctx),
    ...channels,
    ...clipsCommands(ctx),
    ...samplesCommands(ctx, channels.addChannel),
    ...mixerCommands(ctx),
  };
}

export type Commands = ReturnType<typeof createCommands>;
