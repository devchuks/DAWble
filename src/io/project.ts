/**
 * Getting a project out of DAWble and back in: stems, MIDI and the backup file. Everything is
 * made in the browser; nothing new is stored on the server except a restored project and its
 * samples.
 */
import * as Y from "yjs";
import { canonicalJson, readProject, type ProjectSnapshot } from "../../shared/doc";
import { MAX_PATTERN_TICKS, type ChannelInfo } from "../../shared/schema";
import type { Program } from "../audio/program";
import { encodeWav, type WavFormat } from "../audio/wav";
import { audioKind } from "../../shared/audioFile";
import { samples } from "../samples/browser";
import { writeMidi, readMidi, type MidiTrack } from "./midi";
import { unzip, zip, ZipWriter, type ZipEntry } from "./zip";

/** Session storage key (plus room id): samples to upload to a room just made from a backup. */
export const RESTORED_KEY = "dawble:restored:";

/** A file name made safe for every system: letters, digits, spaces and a few marks. */
export const fileName = (s: string) => s.replace(/[^\p{L}\p{N} ._()-]+/gu, "_").trim() || "Untitled";

/**
 * Stems as a zip of WAV files, built one stem at a time: each is encoded as it arrives and its
 * audio let go (cross-check finding 21). Numbered, so two channels with one name both survive.
 * `onStem` reports progress; `signal` cancels between stems.
 */
export async function stemsZipStream(
  stems: AsyncIterable<{ name: string; audio: AudioBuffer; index: number; total: number }>,
  format: WavFormat = "16",
  onStem?: (done: number, total: number) => void,
  signal?: AbortSignal,
): Promise<Blob> {
  const seen = new Map<string, number>();
  const writer = new ZipWriter();
  for await (const s of stems) {
    if (signal?.aborted) throw new DOMException("Export cancelled", "AbortError");
    const base = fileName(s.name);
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    const name = `${String(s.index + 1).padStart(2, "0")} ${base}${n > 1 ? ` ${n}` : ""}.wav`;
    writer.add({ name, data: new Uint8Array(await encodeWav(s.audio, format).arrayBuffer()) });
    onStem?.(s.index + 1, s.total);
  }
  return new Blob(writer.finish().map((p) => p.slice().buffer), { type: "application/zip" });
}

/** Stems as one zip of WAV files (all at once; tests). */
export async function stemsZip(stems: readonly { name: string; audio: AudioBuffer }[]): Promise<Uint8Array> {
  async function* each() {
    for (const [index, s] of stems.entries()) yield { ...s, index, total: stems.length };
  }
  return new Uint8Array(await (await stemsZipStream(each())).arrayBuffer());
}

/** A pattern or the song as a MIDI file: one track per channel that has notes, named after it. */
export function programToMidi(program: Program, channels: readonly ChannelInfo[], bpm: number): Uint8Array {
  const byCh = new Map<number, MidiTrack["notes"][number][]>();
  for (const { note } of program.notes) {
    if (note.mute || note.tick >= program.loopTicks) continue;
    const len = Math.min(note.len, program.loopTicks - note.tick);
    byCh.set(note.ch, [...(byCh.get(note.ch) ?? []), { tick: note.tick, len, pitch: note.pitch, vel: note.vel }]);
  }
  const order = channels.filter((c) => byCh.has(c.ch));
  return writeMidi(
    order.map((c) => ({ name: c.name, notes: byCh.get(c.ch)!, ...(DRUM_INSTRUMENTS.has(c.instrument) ? { drums: true } : {}) })),
    bpm,
  );
}

export interface ImportedTrack {
  readonly name: string;
  /** From MIDI channel 10 (General MIDI drums). */
  readonly drums?: boolean;
  readonly notes: readonly { tick: number; len: number; pitch: number; vel: number }[];
}

/**
 * A MIDI file's tracks at DAWble's 960 ticks per beat, one per MIDI channel used in each track
 * (a single-track General MIDI file holds every instrument, drums included, on its own channel:
 * cross-check finding 22), cut to the longest pattern (16 bars). `cut` counts the notes left out.
 */
export function midiToTracks(bytes: Uint8Array): { tracks: ImportedTrack[]; cut: number } {
  const file = readMidi(bytes);
  const scale = 960 / file.ppq;
  let cut = 0;
  const tracks: ImportedTrack[] = [];
  file.tracks.forEach((t, i) => {
    const byChannel = new Map<number, MidiTrack["notes"][number][]>();
    for (const n of t.notes) byChannel.set(n.channel ?? 0, [...(byChannel.get(n.channel ?? 0) ?? []), n]);
    const base = t.name.trim() || `MIDI ${i + 1}`;
    for (const [channel, list] of [...byChannel].sort((a, b) => a[0] - b[0])) {
      const notes = list
        .map((n) => ({ tick: Math.round(n.tick * scale), len: Math.max(1, Math.round(n.len * scale)), pitch: n.pitch, vel: n.vel }))
        .filter((n) => n.tick < MAX_PATTERN_TICKS || (cut++, false))
        .map((n) => ({ ...n, len: Math.min(n.len, MAX_PATTERN_TICKS - n.tick) }));
      if (!notes.length) continue;
      const drums = channel === 9;
      const name = byChannel.size > 1 ? `${base} ${drums ? "drums" : `ch ${channel + 1}`}` : drums && !/drum/i.test(base) ? `${base} drums` : base;
      tracks.push({ name, notes, ...(drums ? { drums: true as const } : {}) });
    }
  });
  return { tracks, cut };
}

/** DAWble's drum instruments: exported on MIDI channel 10. */
const DRUM_INSTRUMENTS = new Set(["kick", "clap", "hat", "snare", "ohat", "tom", "rim", "shaker", "crash"]);

const EXT: Record<string, string> = { wav: "wav", mp3: "mp3", ogg: "ogg", flac: "flac", aiff: "aif" };

/** The backup: the project's state, a readable copy, and every sample file this browser has. */
export async function backupZip(doc: Y.Doc): Promise<{ data: Uint8Array; missing: number }> {
  const snap = readProject(doc);
  const entries: ZipEntry[] = [
    { name: "project.dawble", data: Y.encodeStateAsUpdate(doc) },
    { name: "project.json", data: new TextEncoder().encode(canonicalJson(snap)) },
  ];
  let missing = 0;
  for (const { id } of snap.samples) {
    const file = await samples.file(id);
    if (!file) {
      missing++;
      continue;
    }
    entries.push({ name: `samples/${id}.${EXT[audioKind(file) ?? "wav"] ?? "wav"}`, data: file });
  }
  return { data: zip(entries), missing };
}

/** Reads a backup: the project's state, and its sample files. Throws with a reason on a bad file. */
export function readBackup(bytes: Uint8Array): { update: Uint8Array; files: Uint8Array[]; snapshot: ProjectSnapshot } {
  const entries = unzip(bytes);
  const state = entries.find((e) => e.name === "project.dawble");
  if (!state) throw new Error("Not a DAWble backup (no project.dawble inside)");
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state.data);
  return {
    update: state.data,
    files: entries.filter((e) => e.name.startsWith("samples/")).map((e) => e.data),
    snapshot: readProject(doc),
  };
}
