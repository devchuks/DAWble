/** Inputs and options shared by the command areas. */
import type { AudioStretchMode, AutoPoint, ChannelField, ChannelIndex, Clip, Note } from "../schema";

export interface CommandOptions {
  /** Id generator for new channels; injectable so tests are deterministic. */
  newChannelId?: () => number;
  /** ID generator; injectable so tests are deterministic. */
  newId?: () => string;
  /** Clock; injectable for tests. The server replaces bin timestamps with its own clock. */
  now?: () => number;
  /**
   * Who is editing: their DAWble id, stored as `by` on every note, clip and sample they add
   * (pasting or duplicating counts as adding). Null or absent: nothing is recorded.
   */
  author?: () => string | null;
  /** An edit was refused because a project limit is reached (the message says which). */
  onLimit?: (message: string) => void;
}

export interface NotePatch {
  readonly id: string;
  /** `mute: false` unmutes. */
  readonly patch: Partial<Pick<Note, "tick" | "len" | "pitch" | "vel" | "pan" | "fine">> & {
    readonly mute?: boolean;
    readonly slide?: boolean;
    readonly porta?: boolean;
  };
}

export interface NoteInput {
  readonly ch: ChannelIndex;
  readonly tick: number;
  readonly len: number;
  readonly pitch: number;
  readonly vel?: number;
  readonly mute?: boolean;
  /** A step note (drawn as a tab), e.g. a note copied from a clicked step. */
  readonly step?: boolean;
  readonly pan?: number;
  readonly fine?: number;
  readonly slide?: boolean;
  readonly porta?: boolean;
}

export interface ClipPatch {
  readonly id: string;
  /** Placement for any clip; offset, gain and fades apply to audio clips only. */
  readonly patch: Partial<Pick<Clip, "track" | "tick" | "len">> & {
    readonly offset?: number;
    readonly gain?: number;
    readonly fadeIn?: number;
    readonly fadeOut?: number;
    /** false unmutes. */
    readonly mute?: boolean;
    /** A pattern clip plays its pattern once (true) or repeats it (false). */
    readonly once?: boolean;
    /** Ticks into a pattern clip's pattern where it begins. */
    readonly start?: number;
    /** An audio clip's playback speed (stretching); 1 removes it. */
    readonly speed?: number;
    /** Whether changing speed keeps the original pitch. */
    readonly stretchMode?: AudioStretchMode;
    readonly fitTempo?: number;
    /** An automation clip's curve. */
    readonly points?: readonly AutoPoint[];
  };
}

/** Channel settings as named in undo labels. */
export const CHANNEL_FIELD_NAMES: Record<ChannelField, string> = {
  vol: "volume",
  pan: "pan",
  root: "root note",
  fine: "fine tune",
  cut: "cut itself",
};
