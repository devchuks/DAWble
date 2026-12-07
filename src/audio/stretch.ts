import { stretchPcm } from "./stretchPcm";

interface StretchJob {
  promise: Promise<AudioBuffer>;
  ready?: AudioBuffer;
}

const lookup = new WeakMap<AudioBuffer, Map<string, StretchJob>>();
const cache = new Map<StretchJob, { key: string; byRange: Map<string, StretchJob>; bytes: number }>();
let cacheBytes = 0;
const CACHE_BYTES = 96 * 1024 * 1024;
const CACHE_ENTRIES = 64;

interface StretchResponse {
  id: number;
  output?: Float32Array<ArrayBuffer>[];
  error?: string;
}
let worker: Worker | null = null;
let next = 0;
let queue = Promise.resolve();
const replies = new Map<number, { resolve: (output: Float32Array<ArrayBuffer>[]) => void; reject: (error: Error) => void }>();

function runStretch(input: Float32Array<ArrayBuffer>[], sampleRate: number, speed: number): Promise<Float32Array<ArrayBuffer>[]> {
  if (!worker) {
    try {
      worker = new Worker(new URL("./stretch.worker.ts", import.meta.url), { type: "module" });
    } catch {
      return Promise.resolve(stretchPcm(input, sampleRate, speed));
    }
    worker.onmessage = ({ data }: MessageEvent<StretchResponse>) => {
      const reply = replies.get(data.id);
      if (!reply) return;
      replies.delete(data.id);
      if (data.output) reply.resolve(data.output);
      else reply.reject(new Error(data.error ?? "Couldn't stretch audio"));
    };
    worker.onerror = () => {
      for (const reply of replies.values()) reply.reject(new Error("Couldn't stretch audio"));
      replies.clear();
      worker?.terminate();
      worker = null;
    };
  }
  const thread = worker;
  return new Promise((resolve, reject) => {
    const id = next++;
    replies.set(id, { resolve, reject });
    try {
      thread.postMessage({ id, input, sampleRate, speed }, input.map((channel) => channel.buffer));
    } catch (error) {
      replies.delete(id);
      reject(error);
    }
  });
}

/** One cached stretch per source buffer, sample range and speed. */
export function requestStretch(source: AudioBuffer, offset: number, duration: number, speed: number): StretchJob | null {
  const from = Math.round(offset * source.sampleRate);
  const to = Math.min(source.length, from + Math.ceil(duration * speed * source.sampleRate));
  if (to <= from) return null;
  let byRange = lookup.get(source);
  if (!byRange) lookup.set(source, (byRange = new Map()));
  const key = `${from}:${to}:${speed}`;
  const existing = byRange.get(key);
  if (existing) {
    const entry = cache.get(existing);
    if (entry) {
      cache.delete(existing);
      cache.set(existing, entry);
    }
    return existing;
  }

  const indexed = byRange;
  const promise = queue.then(async () => {
    const input = Array.from({ length: source.numberOfChannels }, (_, ch) =>
      new Float32Array(source.getChannelData(ch).subarray(from, to)),
    );
    const output = await runStretch(input, source.sampleRate, speed);
    const length = output[0]?.length ?? 0;
    if (!length) throw new Error("Couldn't stretch audio");
    const audio = new AudioBuffer({ numberOfChannels: output.length, length, sampleRate: source.sampleRate });
    output.forEach((samples, ch) => audio.copyToChannel(samples, ch));
    return audio;
  });
  queue = promise.then(() => undefined, () => undefined);
  const job: StretchJob = { promise };
  indexed.set(key, job);
  void promise.then((audio) => {
    job.ready = audio;
    const bytes = audio.length * audio.numberOfChannels * Float32Array.BYTES_PER_ELEMENT;
    cache.set(job, { key, byRange: indexed, bytes });
    cacheBytes += bytes;
    while (cache.size > CACHE_ENTRIES || (cache.size > 1 && cacheBytes > CACHE_BYTES)) {
      const [old, entry] = cache.entries().next().value!;
      entry.byRange.delete(entry.key);
      cache.delete(old);
      cacheBytes -= entry.bytes;
    }
  }, () => undefined);
  return job;
}
