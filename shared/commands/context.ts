/** What every command area gets: the document, id and time sources, and shared lookups. */
import type * as Y from "yjs";
import { nanoid } from "nanoid";
import { isAuthorId, BUILTIN_CHANNELS, MAX_CHANNEL_ID, type ChannelIndex } from "../schema";
import { readChannels } from "../sanitize";
import { getChannels, getNotes, getPattern, isNewerSchema, localOrigin } from "../doc";
import type { CommandOptions } from "./types";

/** "Delete note" / "Delete 3 notes". */
export const label = (verb: string, noun: string, n = 1) =>
  n === 1 ? `${verb} ${noun}` : `${verb} ${n} ${noun}s`;

export function createContext(doc: Y.Doc, options: CommandOptions = {}) {
  const newId = options.newId ?? (() => nanoid());
  // Random, so two people adding a channel at once get different ids. Below 1000 is kept free
  // for the built-in channels (0–4) and any added in future versions.
  const newChannelId = options.newChannelId ?? (() => 1000 + Math.floor(Math.random() * (MAX_CHANNEL_ID - 1000)));
  const channelInfo = (ch: ChannelIndex) => readChannels(getChannels(doc).entries()).find((c) => c.ch === ch);
  const channelName = (ch: ChannelIndex) => channelInfo(ch)?.name ?? BUILTIN_CHANNELS[ch]?.name ?? "Channel";
  const now = options.now ?? (() => Date.now());
  const author = options.author ?? (() => null);
  /** Refuses an edit at a project limit: says so, and returns false for `if (!room(...)) return`. */
  const room = (ok: boolean, message: string) => {
    if (!ok) options.onLimit?.(message);
    return ok;
  };
  /** A new item, credited to whoever adds it now (any `by` it was copied with is replaced). */
  const stamp = <T extends object>(item: T): T => {
    const rest = { ...item } as Record<string, unknown>;
    delete rest.by;
    const by = author();
    return (by && isAuthorId(by) ? { ...rest, by } : rest) as T;
  };
  /**
   * The only place commands open a transaction: one undo step, labelled. Does nothing on a
   * project saved by a newer version (see `isNewerSchema`).
   */
  const transact = (text: string, patternId: string | null, fn: () => void) => {
    if (!isNewerSchema(doc)) doc.transact(fn, localOrigin(text, patternId));
  };
  const notesOf = (patternId: string) => {
    const pattern = getPattern(doc, patternId);
    return pattern ? getNotes(pattern) : undefined;
  };
  return { doc, newId, newChannelId, now, transact, notesOf, channelInfo, channelName, label, stamp, room };
}

export type CommandContext = ReturnType<typeof createContext>;
