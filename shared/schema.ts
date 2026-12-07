/**
 * The shape of a DAWble project and every limit on it.
 * Used by the browser and (from M1) the server, so both agree on what is valid.
 * See docs/03-data-model.md.
 */
import { INSTRUMENT_SPECS, isInstrument, type Instrument } from "./devices";

/**
 * The project format's version. A browser older than the stored version opens the project
 * read-only, and a server older than it leaves the project alone (shared/repair.ts).
 * 2 (27 Nov 2026): note mute, the shared `channels` settings and the Arrangement's `clips`.
 * 3 (M1.5, 28 Nov 2026): device parameters on channels (`"{ch}.{device}.{param}"`); samples,
 *   audio clips, the mixer and automation.
 * 4 (28 Nov 2026): who added each note, clip and sample (`by`); step notes (`step`).
 * 5 (29 Nov 2026): audio clips linked to an Audio Clip channel (`channel`).
 * 6 (29 Nov 2026): audio clips' stretch mode and tempo fitting (`stretchMode`, `fitTempo`).
 * 7 (30 Nov 2026): pattern clips that start part-way into their pattern (`start`: cut and
 *   trimmed pattern clips); pattern colours (`color`); notes' own pan, fine pitch, slide and
 *   portamento (`pan`, `fine`, `slide`, `porta`).
 */
export const SCHEMA_VERSION = 7;

/** Ticks per quarter note. 1 beat = 960, 1 step (16th) = 240, 1 bar (4/4) = 3840. */
export const PPQ = 960;
export const STEP_TICKS = PPQ / 4;
export const BAR_TICKS = PPQ * 4;

/** 1, 2, 4, 8 or 16 bars (8 and 16 since 28 Nov 2026). */
export const LENGTH_STEPS = [16, 32, 64, 128, 256] as const;
export type LengthSteps = (typeof LENGTH_STEPS)[number];
export const DEFAULT_LENGTH_STEPS: LengthSteps = 16;
/** Longest pattern (16 bars). Notes past a shortened pattern's end are kept, so limits use this. */
export const MAX_PATTERN_TICKS = 256 * STEP_TICKS;

/**
 * Swing (FL's channel rack swing): 0–100 %. Every second 16th is played later, up to a third
 * of a step at 100 % (a triplet feel). Applied at playback; the notes don't move.
 */
export const SWING_MAX_TICKS = STEP_TICKS / 3;
/** How late a note at `tick` plays with `swing` (only notes exactly on an off-beat 16th move). */
export const swingOffset = (tick: number, swing: number) =>
  swing > 0 && tick % (2 * STEP_TICKS) === STEP_TICKS ? Math.round((swing / 100) * SWING_MAX_TICKS) : 0;

export const BPM_MIN = 40;
export const BPM_MAX = 240;
export const BPM_DEFAULT = 120;

export const PITCH_MIN = 0;
export const PITCH_MAX = 127;
export const VEL_MIN = 1;
export const VEL_MAX = 127;
export const VEL_DEFAULT = 100;
/** A note's own pan: -100 (left) to 100 (right). */
export const NOTE_PAN_MAX = 100;
/** A note's fine pitch, in cents either way (one octave). */
export const FINE_MAX = 1200;

export const PATTERN_NAME_MAX = 64;
export const USER_NAME_MAX = 32;
export const MAX_PATTERNS = 128;
export const MAX_NOTES_PER_PATTERN = 4096;
export const BIN_DAYS = 30;
export const BIN_MS = BIN_DAYS * 24 * 60 * 60 * 1000;

/** Instruments are devices: described once in `devices.ts` (parameters included). */
export { isInstrument, type Instrument };
/** The instruments a channel can use, with the name a new channel gets. */
export const INSTRUMENTS = INSTRUMENT_SPECS;

/**
 * A channel id: a whole number. The 5 built-in channels are 0–4 and exist in every project
 * without any stored data; channels you add get a random id (see newChannelId), so two people
 * adding a channel at the same moment never collide. Notes refer to their channel by id.
 */
export type ChannelIndex = number;
export const MAX_CHANNEL_ID = 2 ** 31 - 1;
/** Channels on screen at once (not counting deleted ones). */
export const MAX_LIVE_CHANNELS = 64;
export const MAX_STORED_CHANNELS = 256;
export const CHANNEL_NAME_MAX = 32;
/** Channel colours: --ch-0 … --ch-11 in tokens.css. */
export const CHANNEL_COLORS = 12;

export interface ChannelDef {
  readonly index: ChannelIndex;
  readonly name: string;
  readonly instrument: Instrument;
  /** Pitch used when a step is turned on in the Sequencer. */
  readonly defaultPitch: number;
}

/**
 * Every instrument is tuned to C5 (FL Studio naming, MIDI 60): a note on C5 plays the
 * instrument at its natural pitch, and other keys transpose it, drums included.
 */
export const ROOT_PITCH = 60;

/** The 5 channels every project starts with. They can be renamed, recoloured, moved and deleted. */
export const BUILTIN_CHANNELS: readonly ChannelDef[] = [
  { index: 0, name: "Kick", instrument: "kick", defaultPitch: ROOT_PITCH },
  { index: 1, name: "Clap", instrument: "clap", defaultPitch: ROOT_PITCH },
  { index: 2, name: "Hat", instrument: "hat", defaultPitch: ROOT_PITCH },
  { index: 3, name: "808", instrument: "bass", defaultPitch: ROOT_PITCH },
  { index: 4, name: "Keys", instrument: "keys", defaultPitch: ROOT_PITCH },
];
export const isBuiltinChannel = (ch: number) => Number.isInteger(ch) && ch >= 0 && ch < BUILTIN_CHANNELS.length;

/** Note name in FL Studio's convention, where middle C (MIDI 60) is C5. */
export const pitchName = (pitch: number) =>
  `${["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"][((pitch % 12) + 12) % 12]}${Math.floor(pitch / 12)}`;

/** A note as stored in the shared document: one immutable JSON value. */
export interface Note {
  readonly ch: ChannelIndex;
  /** Start, in whole ticks from the pattern start. */
  readonly tick: number;
  /** Length in whole ticks, at least 1. */
  readonly len: number;
  readonly pitch: number;
  readonly vel: number;
  /** Muted notes stay in place but don't play (FL Studio's Mute tool). Absent means not muted. */
  readonly mute?: true;
  /**
   * Made in the Sequencer (FL Studio's step notes): the Piano Roll draws it as a short tab at any
   * zoom. Moving keeps it; resizing it in the Piano Roll makes it an ordinary note. It plays the
   * same either way (one step long). Absent: an ordinary note.
   */
  readonly step?: true;
  /** The note's own pan, -100 to 100, on top of the channel's (FL's note pan). Absent: centre. */
  readonly pan?: number;
  /** Fine pitch in cents, -1200 to 1200 (FL's note fine pitch). Absent: 0. */
  readonly fine?: number;
  /**
   * A slide note (FL's): it doesn't start a sound of its own; the channel's sounding notes bend to
   * its pitch over its length. Absent: an ordinary note.
   */
  readonly slide?: true;
  /** Portamento (FL's porta note): glides from the previous note's pitch. Absent: no glide. */
  readonly porta?: true;
  /** Who added it: their DAWble id (never a name or email), set once when it is created and kept through edits. Absent on older items. */
  readonly by?: string;
}

/** A person's DAWble id as stored in `by` (the random id their browser keeps; see src/collab/identity.ts). */
export const AUTHOR_ID = /^[A-Za-z0-9_-]{1,40}$/;
export const isAuthorId = (v: unknown): v is string => typeof v === "string" && AUTHOR_ID.test(v);

/** Key used when a Sequencer step creates a note, so two people toggling the same step get one note. */
export const stepKey = (ch: ChannelIndex, tick: number) => `s${ch}_${tick}`;

export const isChannelIndex = (n: unknown): n is ChannelIndex =>
  Number.isInteger(n) && (n as number) >= 0 && (n as number) <= MAX_CHANNEL_ID;

export const isLengthSteps = (n: unknown): n is LengthSteps =>
  LENGTH_STEPS.includes(n as LengthSteps);

// ---------- Key and scale (shared; the Piano Roll highlights it, as FL Studio's scale highlighting) ----------

export const ROOT_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"] as const;
export const SCALES = [
  { id: "major", name: "Major", steps: [0, 2, 4, 5, 7, 9, 11] },
  { id: "minor", name: "Minor", steps: [0, 2, 3, 5, 7, 8, 10] },
  { id: "harmonic-minor", name: "Harmonic minor", steps: [0, 2, 3, 5, 7, 8, 11] },
  { id: "melodic-minor", name: "Melodic minor", steps: [0, 2, 3, 5, 7, 9, 11] },
  { id: "dorian", name: "Dorian", steps: [0, 2, 3, 5, 7, 9, 10] },
  { id: "phrygian", name: "Phrygian", steps: [0, 1, 3, 5, 7, 8, 10] },
  { id: "lydian", name: "Lydian", steps: [0, 2, 4, 6, 7, 9, 11] },
  { id: "mixolydian", name: "Mixolydian", steps: [0, 2, 4, 5, 7, 9, 10] },
  { id: "locrian", name: "Locrian", steps: [0, 1, 3, 5, 6, 8, 10] },
  { id: "major-pentatonic", name: "Major pentatonic", steps: [0, 2, 4, 7, 9] },
  { id: "minor-pentatonic", name: "Minor pentatonic", steps: [0, 3, 5, 7, 10] },
  { id: "blues", name: "Blues", steps: [0, 3, 5, 6, 7, 10] },
] as const;
export type ScaleId = (typeof SCALES)[number]["id"];
/** The project's key: a root (0 = C … 11 = B) and a scale. */
export interface ProjectKey {
  readonly root: number;
  readonly scale: ScaleId;
}
export const isScaleId = (v: unknown): v is ScaleId => SCALES.some((s) => s.id === v);

// ---------- Channel settings (shared, per channel) ----------

/** Volume in percent (100 = the channel's normal level), pan -100..100, root note, fine tune in cents. */
export interface ChannelSettings {
  readonly vol: number;
  readonly pan: number;
  /** The key at which the instrument plays at its natural pitch (FL's root note). C5 = 60. */
  readonly root: number;
  readonly fine: number;
  /** FL's "Cut itself": 1 = a new note on this channel stops the one still sounding. */
  readonly cut: number;
}
export const CHANNEL_FIELDS = ["vol", "pan", "root", "fine", "cut"] as const;
export type ChannelField = (typeof CHANNEL_FIELDS)[number];
export const CHANNEL_LIMITS: Readonly<Record<ChannelField, { min: number; max: number; def: number }>> = {
  vol: { min: 0, max: 125, def: 100 },
  pan: { min: -100, max: 100, def: 0 },
  root: { min: PITCH_MIN, max: PITCH_MAX, def: ROOT_PITCH },
  fine: { min: -100, max: 100, def: 0 },
  cut: { min: 0, max: 1, def: 0 },
};
export const DEFAULT_CHANNEL: ChannelSettings = { vol: 100, pan: 0, root: ROOT_PITCH, fine: 0, cut: 0 };
/** Key in the `channels` map: one key per field, so two people changing volume and pan both win. */
/** A channel's identity and look, stored next to its settings (one key per field). */
export const CHANNEL_INFO_FIELDS = ["name", "inst", "col", "order", "del", "smp", "out", "ac"] as const;
export type ChannelInfoField = (typeof CHANNEL_INFO_FIELDS)[number];
export type ChannelKeyField = ChannelField | ChannelInfoField;
export const channelKey = (ch: ChannelIndex, field: ChannelKeyField) => `${ch}.${field}`;
/** Key of one device parameter on a channel: `"{ch}.{device}.{param}"` (see devices.ts). */
export const channelParamKey = (ch: ChannelIndex, device: string, param: string) => `${ch}.${device}.${param}`;
/** Stored parameter values of a channel, by device then parameter; missing means the default. */
export type DeviceParams = Readonly<Record<string, Readonly<Record<string, number>>>>;

/** Everything about one channel, as read from the `channels` map (defaults filled in). */
export interface ChannelInfo extends ChannelSettings {
  readonly ch: ChannelIndex;
  readonly name: string;
  readonly instrument: Instrument;
  /** Colour 0–11 (--ch-N). */
  readonly color: number;
  /** Position in the Sequencer: lower first. */
  readonly order: number;
  /** When it was deleted (it can be restored), or null. */
  readonly deleted: number | null;
  /** Device parameters set on this channel (others are at their default). */
  readonly params: DeviceParams;
  /** The sampler's sample (an id in the `samples` list), or null. */
  readonly sample: string | null;
  /** An Audio Clip channel created from the Arrangement. */
  readonly audioClip?: true;
  /** The mixer track it plays into: 0 = Master, 1–16 = inserts (FL's channel routing). */
  readonly out: number;
}

// ---------- Mixer ----------

/** Insert tracks besides the master (FL has 125; 16 covers a beat). */
export const INSERTS = 16;
/** Effect slots on each mixer track. */
export const FX_SLOTS = 8;
export const MIXER_NAME_MAX = 32;
export const MIXER_LIMITS = {
  vol: { min: 0, max: 125, def: 100 },
  pan: { min: -100, max: 100, def: 0 },
  /** Stereo separation: -100 mono, 0 as it comes, 100 twice as wide. */
  sep: { min: -100, max: 100, def: 0 },
  /** Send level, percent. */
  send: { min: 0, max: 100, def: 0 },
} as const;

/** One effect in a slot: the device and its stored parameters (others at their default). */
export interface EffectSlot {
  readonly device: string;
  readonly params: Readonly<Record<string, number>>;
  /** Switched off (bypassed): the sound passes it by; its settings stay. Absent: on. */
  readonly off?: true;
}

/** One mixer track (0 = Master). */
export interface MixerTrack {
  readonly n: number;
  readonly name: string;
  readonly vol: number;
  readonly pan: number;
  /** Stereo separation (MIXER_LIMITS.sep): -100 mono, 0 unchanged, 100 twice as wide. */
  readonly sep: number;
  /** FX_SLOTS entries, null where empty. */
  readonly effects: readonly (EffectSlot | null)[];
  /** Send levels to higher-numbered inserts, by insert number (FL's sends; no loops possible). */
  readonly sends: Readonly<Record<number, number>>;
}

export const defaultMixerName = (n: number) => (n === 0 ? "Master" : `Insert ${n}`);

// ---------- Samples ----------

/** A sample in the project's list: its file's name, size and length. The id is the file's SHA-256. */
export interface SampleInfo {
  readonly name: string;
  readonly bytes: number;
  /** Length in milliseconds. */
  readonly ms: number;
  /** Who added it: their DAWble id (never a name or email), set once when it is created and kept through edits. Absent on older items. */
  readonly by?: string;
}
export const SAMPLE_NAME_MAX = 64;
/** Samples listed in one project (each up to 10 MB, 100 MB in all). */
export const MAX_SAMPLES = 512;
/** Longest sample: 10 minutes (a 10 MB MP3 can be long). */
export const SAMPLE_MAX_MS = 10 * 60 * 1000;

// ---------- Arrangement ----------

/** Lanes in the Arrangement. Any clip can go on any lane, as in FL Studio's Playlist. */
export const TRACK_COUNT = 16;
/** Longest song: 512 bars. */
export const SONG_MAX_TICKS = 512 * BAR_TICKS;
export const MAX_CLIPS = 2048;
export const TRACK_NAME_MAX = 32;
/** The name shown for a track that hasn't been named. */
export const defaultTrackName = (track: number) => `Track ${track + 1}`;

/** A pattern placed in the Arrangement: one immutable JSON value. Longer than the pattern repeats it. */
export interface PatternClip {
  readonly pattern: string;
  readonly track: number;
  readonly tick: number;
  readonly len: number;
  /** Muted clips stay in place but don't play. Absent means not muted. */
  readonly mute?: true;
  /** Plays the pattern once; the rest of a longer clip is silent. Absent: it repeats (FL's default). */
  readonly once?: true;
  /**
   * Ticks into the pattern where the clip begins (the right half of a cut, a clip trimmed from the
   * left, or slipped). Absent means 0. A note that starts before the clip's start isn't played.
   */
  readonly start?: number;
  /** Who added it: their DAWble id (never a name or email), set once when it is created and kept through edits. Absent on older items. */
  readonly by?: string;
}

/**
 * A sample placed in the Arrangement (FL's audio clip): one immutable JSON value. It plays the
 * file from `offset` for `len` ticks, at the file's own speed (no time-stretch), and stops at the
 * end of the file. Cutting and trimming only change these numbers; the file is never edited.
 */
export interface AudioClip {
  readonly sample: string;
  /** The Audio Clip channel. Older clips play directly into the master. */
  readonly channel?: ChannelIndex;
  readonly track: number;
  readonly tick: number;
  readonly len: number;
  /** Where in the file the clip starts, in ms (trimming the start, or the right half of a cut). */
  readonly offset: number;
  /** Clip gain in dB, 0.1 dB steps. */
  readonly gain: number;
  /** Fade in and out, in ms. */
  readonly fadeIn: number;
  readonly fadeOut: number;
  readonly mute?: true;
  /**
   * Source audio consumed per second of playback. Absent means 1.
   */
  readonly speed?: number;
  readonly stretchMode?: AudioStretchMode;
  /** Project tempo at which speed was set by Fit to tempo. */
  readonly fitTempo?: number;
  /** Who added it: their DAWble id (never a name or email), set once when it is created and kept through edits. Absent on older items. */
  readonly by?: string;
}

export const CLIP_SPEED_MIN = 0.25;
export const CLIP_SPEED_MAX = 4;
export type AudioStretchMode = "stretch" | "resample";
export const audioStretchMode = (clip: AudioClip): AudioStretchMode =>
  clip.stretchMode ?? (clip.speed === undefined ? "stretch" : "resample");
export const clipSpeedAtTempo = (clip: Pick<AudioClip, "speed" | "fitTempo">, bpm: number): number =>
  (clip.speed ?? 1) * (clip.fitTempo === undefined ? 1 : bpm / clip.fitTempo);

/** One point of an automation curve: ticks from the clip's start, and a value 0–1 of the target's range. */
export interface AutoPoint {
  readonly t: number;
  readonly v: number;
}

/**
 * An automation clip (FL's): a curve over time for one setting, `target` (see automation.ts).
 * Straight lines between points; before the first point and after the last, their values.
 */
export interface AutoClip {
  readonly auto: string;
  readonly track: number;
  readonly tick: number;
  readonly len: number;
  /** Sorted by `t`, 1–64 points. */
  readonly points: readonly AutoPoint[];
  readonly mute?: true;
  /** Who added it: their DAWble id (never a name or email), set once when it is created and kept through edits. Absent on older items. */
  readonly by?: string;
}

export type Clip = PatternClip | AudioClip | AutoClip;
export const isAudioClip = (c: Clip): c is AudioClip => "sample" in c;
export const isAutoClip = (c: Clip): c is AutoClip => "auto" in c;
export const isPatternClip = (c: Clip): c is PatternClip => "pattern" in c;
export const MAX_AUTO_POINTS = 64;

export const CLIP_GAIN_MIN = -60;
export const CLIP_GAIN_MAX = 12;
/** Longest fade, and the furthest into a file a clip can start (the longest sample). */
export const CLIP_FADE_MAX_MS = 60_000;
