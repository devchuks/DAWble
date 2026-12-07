import { stretchPcm } from "./stretchPcm";

interface StretchRequest {
  id: number;
  input: Float32Array<ArrayBuffer>[];
  sampleRate: number;
  speed: number;
}

self.onmessage = ({ data }: MessageEvent<StretchRequest>) => {
  try {
    const output = stretchPcm(data.input, data.sampleRate, data.speed);
    self.postMessage({ id: data.id, output }, { transfer: output.map((channel) => channel.buffer) });
  } catch (error) {
    self.postMessage({ id: data.id, error: error instanceof Error ? error.message : "Couldn't stretch audio" });
  }
};
