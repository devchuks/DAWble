import { describe, expect, it } from "vitest";
import { measureWaveform, measureWaveformAsync } from "./peaks";

describe("measuring in slices (finding 11: no long stall while playing)", () => {
  it("gives exactly what measuring in one go gives, for a file longer than one slice", async () => {
    const frames = 700_001;
    const left = new Float32Array(frames).map((_, i) => Math.sin(i / 37) * ((i % 9000) / 9000));
    const right = new Float32Array(frames).map((_, i) => Math.cos(i / 53) * 0.3);
    const audio = { numberOfChannels: 2, length: frames, sampleRate: 48000, getChannelData: (c: number) => (c ? right : left) };
    const once = measureWaveform(audio, true);
    const sliced = await measureWaveformAsync(audio, true);
    expect(sliced.peaks).toEqual(once.peaks);
    expect(sliced.energy).toEqual(once.energy);
  });
});
