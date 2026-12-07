import { afterEach, expect, it, vi } from "vitest";
import { SAMPLE_MAX_BYTES } from "../../shared/audioFile";
import { samples } from "./browser";
import { importAudioFile, samplesFromDrop } from "./import";

afterEach(() => vi.restoreAllMocks());

it("rejects oversized files before reading them", async () => {
  const file = new File([], "large.wav", { type: "audio/wav" });
  const read = vi.spyOn(file, "arrayBuffer");
  Object.defineProperty(file, "size", { value: SAMPLE_MAX_BYTES * 200 });
  expect(await importAudioFile(file)).toBeNull();
  expect(read).not.toHaveBeenCalled();
});

it("decodes dropped files one at a time and keeps their order", async () => {
  let active = 0;
  const load = vi.spyOn(samples, "import").mockImplementation(async (data) => {
    expect(++active).toBe(1);
    await Promise.resolve();
    active--;
    return {
      id: String(data[0]), bytes: data.length, peaks: new Float32Array([1]),
      audio: { length: 1, sampleRate: 48000, numberOfChannels: 1, getChannelData: () => new Float32Array([1]) },
    };
  });
  const files = Array.from({ length: 20 }, (_, i) => new File([Uint8Array.of(i)], `${i}.wav`, { type: "audio/wav" }));
  const drop = { files, getData: () => "" } as unknown as DataTransfer;
  expect((await samplesFromDrop(drop)).map((sample) => sample.id)).toEqual(files.map((_, i) => String(i)));
  expect(load).toHaveBeenCalledTimes(files.length);
});
