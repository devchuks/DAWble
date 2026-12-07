/**
 * The one sample store in the browser (docs/06-audio-engine.md#samples). Everything that uses a
 * sample goes through it: the sampler, the sound browser, audio clips, waveform drawing and
 * export.
 *
 * - A sample's id is the SHA-256 of its file, so the same file is stored once, anywhere.
 * - `import` checks a file (audio by its bytes, at most 10 MB, decodable, not silent), computes
 *   its peaks once, keeps it on this device, and uploads it to the room when the project is
 *   shared.
 * - `load` looks on this device first, then downloads; two requests for one file share one
 *   download.
 * - Decoded audio stays in memory while something holds it (`retain`/`release`).
 * - A file that hasn't arrived yet is not an error: its status is "missing" and whatever uses it
 *   says so ("Missing sample") and keeps working.
 *
 * Storage, network and decoding are passed in, so the logic is unit-tested without a browser.
 */
import { audioKind, sampleId, SAMPLE_MAX_BYTES } from "../../shared/audioFile";
import { SAMPLE_MAX_MS } from "../../shared/schema";
import { measureWaveformAsync, isSilent, type AudioLike } from "./peaks";

export type SampleStatus = "local" | "uploading" | "downloading" | "missing" | "failed" | "unreadable";

/** This device's copy of sample files and their peaks (IndexedDB in the browser). */
export interface LocalFiles {
  get(id: string): Promise<{ bytes: Uint8Array; peaks: Float32Array; energy?: Float32Array } | undefined>;
  put(id: string, bytes: Uint8Array, peaks: Float32Array, energy?: Float32Array): Promise<void>;
}

/** The project's room (shared projects only). */
export interface RemoteFiles {
  upload(id: string, bytes: Uint8Array): Promise<void>;
  /** The file, or null when the room doesn't have it (yet). Throws on network failure. */
  download(id: string): Promise<Uint8Array | null>;
}

export type Decode = (bytes: Uint8Array) => Promise<AudioLike>;

export class SampleError extends Error {}

const durationExceeded = (audio: AudioLike) => audio.length / audio.sampleRate * 1000 > SAMPLE_MAX_MS;

interface Entry {
  status: SampleStatus;
  audio?: AudioLike;
  peaks?: Float32Array;
  energy?: Float32Array;
  refs: number;
  loading?: Promise<AudioLike | null>;
}

/** Decodes, or marks the sample unreadable in this browser (e.g. AIFF in Chrome): no endless retry. */

export interface Imported {
  readonly id: string;
  readonly audio: AudioLike;
  readonly peaks: Float32Array;
  readonly bytes: number;
}

export class SampleStore {
  private readonly entries = new Map<string, Entry>();
  private readonly listeners = new Set<() => void>();
  private remote: RemoteFiles | null;

  constructor(
    private readonly local: LocalFiles,
    private readonly decode: Decode,
    remote: RemoteFiles | null = null,
  ) {
    this.remote = remote;
  }

  /** Sets (or clears) the room, when a shared project opens or closes. */
  setRemote(remote: RemoteFiles | null) {
    this.remote = remote;
  }

  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit() {
    this.listeners.forEach((l) => l());
  }

  private entry(id: string): Entry {
    let e = this.entries.get(id);
    if (!e) this.entries.set(id, (e = { status: "missing", refs: 0 }));
    return e;
  }

  private set(id: string, patch: Partial<Entry>) {
    Object.assign(this.entry(id), patch);
    this.emit();
  }

  status(id: string): SampleStatus {
    return this.entries.get(id)?.status ?? "missing";
  }

  /** Decoded audio if it is in memory now (playback never waits). */
  get(id: string): AudioLike | undefined {
    return this.entries.get(id)?.audio;
  }

  peaks(id: string): Float32Array | undefined {
    return this.entries.get(id)?.peaks;
  }

  energy(id: string): Float32Array | undefined {
    return this.entries.get(id)?.energy;
  }

  /** Checks, stores and (when shared) uploads a file. Throws SampleError with a reason to show. */
  async import(file: Uint8Array): Promise<Imported> {
    if (file.byteLength > SAMPLE_MAX_BYTES) throw new SampleError("File over 10 MB");
    if (!audioKind(file)) throw new SampleError("Not an audio file DAWble can read (WAV, MP3, OGG, FLAC or AIFF)");
    let audio: AudioLike;
    try {
      audio = await this.decode(file);
    } catch (error) {
      if (error instanceof SampleError) throw error;
      throw new SampleError("The file couldn't be decoded");
    }
    if (durationExceeded(audio)) throw new SampleError("Audio over 10 minutes");
    if (!audio.length) throw new SampleError("The file is empty");
    const { peaks, energy } = await measureWaveformAsync(audio, true);
    if (isSilent(peaks)) throw new SampleError("The file is silent");
    const id = await sampleId(file);
    try {
      await this.local.put(id, file, peaks, energy);
    } catch {
      // Not saved on this device. In a shared project the room keeps it (the upload below);
      // otherwise this device would be its only copy, so refuse rather than lose it on reload.
      if (!this.remote) throw new SampleError("Couldn't save the file on this device (is the disk full?)");
    }
    const e = this.entry(id);
    this.set(id, { audio, peaks, energy, status: this.remote ? "uploading" : "local", refs: e.refs });
    if (this.remote) void this.send(id, file);
    return { id, audio, peaks, bytes: file.byteLength };
  }

  private async send(id: string, bytes: Uint8Array) {
    try {
      await this.remote!.upload(id, bytes);
      this.set(id, { status: "local" });
    } catch {
      this.set(id, { status: "failed" });
    }
  }

  /** Uploads again a file whose upload failed (it is still on this device). */
  async retryUpload(id: string) {
    const stored = await this.local.get(id);
    if (!stored || !this.remote) return;
    this.set(id, { status: "uploading" });
    await this.send(id, stored.bytes);
  }

  /**
   * Tries again whatever failed for a sample in use: an upload whose file is here and decoded (it
   * failed going up), or else the load (missing, or the download failed).
   */
  retry(id: string): Promise<unknown> {
    const e = this.entries.get(id);
    if (e?.audio && e.status === "failed" && this.remote) return this.retryUpload(id);
    return this.load(id);
  }

  /** Decoded audio: from memory, this device, or the room. Null when it isn't available (yet). */
  load(id: string): Promise<AudioLike | null> {
    const e = this.entry(id);
    if (e.audio) return Promise.resolve(e.audio);
    e.loading ??= this.fetch(id).finally(() => {
      e.loading = undefined;
    });
    return e.loading;
  }

  private async decodeOrMark(id: string, bytes: Uint8Array): Promise<AudioLike | null> {
    try {
      if (bytes.byteLength > SAMPLE_MAX_BYTES) throw new SampleError("File over 10 MB");
      const audio = await this.decode(bytes);
      if (durationExceeded(audio)) throw new SampleError("Audio over 10 minutes");
      return audio;
    } catch {
      // A file this browser can't decode (AIFF in Chrome and Firefox): say so once, and don't
      // retry it every few seconds (cross-check finding 46).
      this.set(id, { status: "unreadable" });
      return null;
    }
  }

  private async fetch(id: string): Promise<AudioLike | null> {
    // A device that can't be read is like one without the file: the room may still have it.
    let stored: Awaited<ReturnType<LocalFiles["get"]>>;
    try {
      stored = await this.local.get(id);
    } catch {
      stored = undefined;
    }
    if (stored) {
      const audio = await this.decodeOrMark(id, stored.bytes);
      if (!audio) return null;
      const energy = stored.energy ?? this.entry(id).energy ?? (await measureWaveformAsync(audio, true)).energy;
      this.set(id, { audio, peaks: stored.peaks, energy, status: this.status(id) === "uploading" ? "uploading" : "local" });
      return audio;
    }
    if (!this.remote) {
      this.set(id, { status: "missing" });
      return null;
    }
    this.set(id, { status: "downloading" });
    let bytes: Uint8Array | null;
    try {
      bytes = await this.remote.download(id);
    } catch {
      this.set(id, { status: "failed" });
      return null;
    }
    if (!bytes || (await sampleId(bytes)) !== id) {
      this.set(id, { status: "missing" });
      return null;
    }
    const audio = await this.decodeOrMark(id, bytes);
    if (!audio) return null;
    const { peaks, energy } = await measureWaveformAsync(audio, true);
    try {
      await this.local.put(id, bytes, peaks, energy);
    } catch {
      // Not kept on this device: it plays from memory now and is downloaded again next time.
    }
    this.set(id, { audio, peaks, energy, status: "local" });
    return audio;
  }

  /** The sample's file, from this device (for the backup). Undefined when it isn't here. */
  async file(id: string): Promise<Uint8Array | undefined> {
    return (await this.local.get(id))?.bytes;
  }

  /** Uploads a file this device has to the room (after opening a backup there). */
  async upload(id: string): Promise<void> {
    const stored = await this.local.get(id);
    if (!stored || !this.remote) return;
    this.set(id, { status: "uploading" });
    await this.send(id, stored.bytes);
  }

  /** Something uses this sample: load it and keep it in memory. */
  retain(id: string): Promise<AudioLike | null> {
    this.entry(id).refs++;
    return this.load(id);
  }

  /** Nothing uses it any more: drop the decoded audio (the file stays on this device). */
  release(id: string) {
    const e = this.entries.get(id);
    if (!e) return;
    e.refs = Math.max(0, e.refs - 1);
    if (!e.refs) e.audio = undefined;
  }
}
