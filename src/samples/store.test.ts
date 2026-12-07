/**
 * The sample store's rules (docs/06-audio-engine.md#samples), with in-memory storage, network
 * and decoder standing in for IndexedDB, the room and Web Audio.
 */
import { describe, expect, it, vi } from "vitest";
import { SampleError, SampleStore, type LocalFiles, type RemoteFiles } from "./store";
import { computePeaks, PEAK_FRAMES, silenceBounds, type AudioLike } from "./peaks";
import { sampleId } from "../../shared/audioFile";

/** A tiny "WAV": the RIFF/WAVE header DAWble checks, then bytes the fake decoder reads as samples. */
function wav(samples: number[]): Uint8Array {
  const head = new TextEncoder().encode("RIFF\0\0\0\0WAVE");
  return new Uint8Array([...head, ...samples.map((s) => Math.round((s + 1) * 127))]);
}
const decode = async (bytes: Uint8Array): Promise<AudioLike> => {
  if (bytes.length > 12 && bytes[12] === 255 && bytes[13] === 255) throw new Error("corrupt");
  const data = new Float32Array([...bytes.slice(12)].map((b) => b / 127 - 1));
  return { numberOfChannels: 1, length: data.length, sampleRate: 48000, getChannelData: () => data };
};
function memoryFiles(): LocalFiles & { rows: Map<string, unknown> } {
  const rows = new Map<string, { bytes: Uint8Array; peaks: Float32Array }>();
  return { rows, get: async (id) => rows.get(id), put: async (id, bytes, peaks) => void rows.set(id, { bytes, peaks }) };
}
function memoryRoom(): RemoteFiles & { files: Map<string, Uint8Array>; downloads: number } {
  const room = {
    files: new Map<string, Uint8Array>(),
    downloads: 0,
    upload: async (id: string, bytes: Uint8Array) => {
      await new Promise((r) => setTimeout(r, 5));
      room.files.set(id, bytes);
    },
    download: async (id: string) => {
      room.downloads++;
      await new Promise((r) => setTimeout(r, 5));
      return room.files.get(id) ?? null;
    },
  };
  return room;
}
const sound = wav([0, 0.5, -0.5, 0.25, 0, 0, 0.1, 0]);

describe("importing a file", () => {
  it("refuses what isn't usable audio, saying why", async () => {
    const store = new SampleStore(memoryFiles(), decode);
    await expect(store.import(new TextEncoder().encode("just some text, not audio"))).rejects.toThrow(/Not an audio file/);
    await expect(store.import(wav([]))).rejects.toThrow(SampleError);
    await expect(store.import(wav([0, 0, 0, 0]))).rejects.toThrow(/silent/);
    await expect(store.import(new Uint8Array([...new TextEncoder().encode("RIFF\0\0\0\0WAVE"), 255, 255, 1]))).rejects.toThrow(/couldn't be decoded/);
    await expect(store.import(new Uint8Array(10 * 1024 * 1024 + 1))).rejects.toThrow(/10 MB/);
  });

  it("keeps it on this device with its peaks; its id is the file's hash; on a device-only project it is local", async () => {
    const files = memoryFiles();
    const store = new SampleStore(files, decode);
    const imported = await store.import(sound);
    expect(imported.id).toBe(await sampleId(sound));
    expect(files.rows.has(imported.id)).toBe(true);
    expect(store.status(imported.id)).toBe("local");
    expect(store.peaks(imported.id)).toEqual(computePeaks(await decode(sound)));
  });

  it("refuses a decoded sample over ten minutes without saving it", async () => {
    const files = memoryFiles();
    const long = new SampleStore(files, async () => ({ ...await decode(sound), length: 600 * 48000 + 1 }));
    await expect(long.import(sound)).rejects.toThrow(/10 minutes/);
    expect(files.rows.size).toBe(0);
  });

  it("in a shared project it uploads in the background: uploading, then local", async () => {
    const room = memoryRoom();
    const store = new SampleStore(memoryFiles(), decode, room);
    const { id } = await store.import(sound);
    expect(store.status(id)).toBe("uploading");
    await vi.waitFor(() => expect(store.status(id)).toBe("local"));
    expect(room.files.get(id)).toEqual(sound);
  });

  it("a failed upload is marked failed and can be retried", async () => {
    const room = memoryRoom();
    let fail = true;
    const flaky: RemoteFiles = { ...room, upload: async (id, b) => (fail ? Promise.reject(new Error("offline")) : room.upload(id, b)) };
    const store = new SampleStore(memoryFiles(), decode, flaky);
    const { id } = await store.import(sound);
    await vi.waitFor(() => expect(store.status(id)).toBe("failed"));
    fail = false;
    await store.retryUpload(id);
    expect(store.status(id)).toBe("local");
    expect(room.files.has(id)).toBe(true);
  });
});

describe("loading a sample", () => {
  it("uses this device's copy without the network", async () => {
    const files = memoryFiles();
    const room = memoryRoom();
    const id = (await new SampleStore(files, decode).import(sound)).id;
    const store = new SampleStore(files, decode, room);
    expect(await store.load(id)).not.toBeNull();
    expect(room.downloads).toBe(0);
    expect(store.status(id)).toBe("local");
    expect(store.peaks(id)).toBeDefined();
  });

  it("downloads from the room once, even when asked twice at once, and keeps a copy", async () => {
    const room = memoryRoom();
    const id = await sampleId(sound);
    room.files.set(id, sound);
    const files = memoryFiles();
    const store = new SampleStore(files, decode, room);
    const [a, b] = await Promise.all([store.load(id), store.load(id)]);
    expect(a).toBe(b);
    expect(room.downloads).toBe(1);
    expect(files.rows.has(id)).toBe(true);
    expect(store.status(id)).toBe("local");
  });

  it("a file the room doesn't have yet is missing, not an error; it loads once it arrives", async () => {
    const room = memoryRoom();
    const store = new SampleStore(memoryFiles(), decode, room);
    const id = await sampleId(sound);
    expect(await store.load(id)).toBeNull();
    expect(store.status(id)).toBe("missing");
    room.files.set(id, sound);
    expect(await store.load(id)).not.toBeNull();
    expect(store.status(id)).toBe("local");
  });

  it("a download whose bytes don't match the id is refused", async () => {
    const room = memoryRoom();
    const id = await sampleId(sound);
    room.files.set(id, wav([0.9, 0.9]));
    const store = new SampleStore(memoryFiles(), decode, room);
    expect(await store.load(id)).toBeNull();
    expect(store.status(id)).toBe("missing");
  });

  it("a network failure is marked failed; loading again retries", async () => {
    const room = memoryRoom();
    const id = await sampleId(sound);
    room.files.set(id, sound);
    let down = true;
    const store = new SampleStore(memoryFiles(), decode, { ...room, download: async (x) => (down ? Promise.reject(new Error("offline")) : room.download(x)) });
    expect(await store.load(id)).toBeNull();
    expect(store.status(id)).toBe("failed");
    down = false;
    expect(await store.load(id)).not.toBeNull();
  });

  it("decoded audio is dropped from memory when the last user releases it; the file stays on the device", async () => {
    const files = memoryFiles();
    const store = new SampleStore(files, decode);
    const { id } = await store.import(sound);
    await store.retain(id);
    await store.retain(id);
    store.release(id);
    expect(store.get(id)).toBeDefined();
    store.release(id);
    expect(store.get(id)).toBeUndefined();
    expect(files.rows.has(id)).toBe(true);
    expect(await store.load(id)).not.toBeNull();
  });
});

describe("peaks", () => {
  it("one peak per block: the loudest level over all channels", () => {
    const left = new Float32Array(PEAK_FRAMES * 2).fill(0.1);
    const right = new Float32Array(PEAK_FRAMES * 2);
    right[PEAK_FRAMES + 3] = -0.8;
    const peaks = computePeaks({ numberOfChannels: 2, length: left.length, sampleRate: 48000, getChannelData: (c) => (c ? right : left) });
    expect([...peaks].map((p) => +p.toFixed(2))).toEqual([0.1, 0.8]);
  });

  it("Trim finds where the sound starts and ends (quieter than -50 dB is silence), rounded outwards to whole blocks", () => {
    // 0.0001 (-80 dB) and 0.001 (-60 dB) are below -50 dB: trimmed. 0.004 (-48 dB) is kept.
    const peaks = new Float32Array([0, 0.0001, 0.5, 0.2, 0.001, 0]);
    expect(silenceBounds(peaks, 6 * PEAK_FRAMES - 10)).toEqual({ start: 2 * PEAK_FRAMES, end: 4 * PEAK_FRAMES });
    expect(silenceBounds(new Float32Array([0.004, 0, 0]), 3 * PEAK_FRAMES)).toEqual({ start: 0, end: PEAK_FRAMES });
    expect(silenceBounds(new Float32Array([0, 0]), 2 * PEAK_FRAMES)).toBeNull();
  });
});

describe("when storage or the network fails (cross-check finding 4)", () => {
  const broken = (fail: "get" | "put" | "both"): LocalFiles => ({
    get: async () => {
      if (fail !== "put") throw new Error("read failed");
      return undefined;
    },
    put: async () => {
      if (fail !== "get") throw new Error("disk full");
    },
  });

  it("a device that can't be read still gets the file from the room", async () => {
    const room = memoryRoom();
    const id = await sampleId(sound);
    room.files.set(id, sound);
    const store = new SampleStore(broken("get"), decode, room);
    expect(await store.load(id)).not.toBeNull();
    expect(room.downloads).toBe(1);
  });

  it("a download that can't be saved here still plays, from memory", async () => {
    const room = memoryRoom();
    const id = await sampleId(sound);
    room.files.set(id, sound);
    const store = new SampleStore(broken("put"), decode, room);
    expect(await store.load(id)).not.toBeNull();
    expect(store.get(id)).toBeDefined();
  });

  it("importing on a full disk: refused when this device would be its only copy, uploaded when shared", async () => {
    await expect(new SampleStore(broken("put"), decode).import(sound)).rejects.toThrow(/Couldn't save the file on this device/);
    const room = memoryRoom();
    const shared = new SampleStore(broken("put"), decode, room);
    const { id } = await shared.import(sound);
    await vi.waitFor(() => expect(room.files.has(id)).toBe(true));
  });

  it("a failed upload is sent again by retry, not just reloaded", async () => {
    const room = memoryRoom();
    let fail = true;
    const flaky: RemoteFiles = {
      upload: async (id, bytes) => {
        if (fail) throw new Error("offline");
        await room.upload(id, bytes);
      },
      download: room.download,
    };
    const store = new SampleStore(memoryFiles(), decode, flaky);
    const { id } = await store.import(sound);
    await vi.waitFor(() => expect(store.status(id)).toBe("failed"));
    fail = false;
    await store.retry(id);
    expect(store.status(id)).toBe("local");
    expect(room.files.has(id)).toBe(true);
  });
});

describe("a file this browser can't decode (cross-check finding 46)", () => {
  it("is marked unreadable instead of staying on Downloading", async () => {
    const room = memoryRoom();
    const bad = new Uint8Array([...new TextEncoder().encode("RIFF\0\0\0\0WAVE"), 255, 255, 1]); // the fake decoder rejects it
    const id = await sampleId(bad);
    room.files.set(id, bad);
    const store = new SampleStore(memoryFiles(), decode, room);
    expect(await store.load(id)).toBeNull();
    expect(store.status(id)).toBe("unreadable");
  });
});
