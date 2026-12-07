/**
 * Peaks: a sample's loudest level per block of frames, computed once at import and saved with
 * the file. They draw waveforms at any zoom and find the silence at each end (FL Studio's Trim).
 * Pure functions; unit-tested in peaks.test.ts.
 */

/** Frames per peak: about 5.8 ms at 44.1 kHz; a 10 MB file gives about 10 000 peaks. */
export const PEAK_FRAMES = 256;

/** What `computePeaks` reads from an AudioBuffer. */
export interface AudioLike {
  readonly numberOfChannels: number;
  readonly length: number;
  readonly sampleRate: number;
  getChannelData(channel: number): Float32Array;
}

/** Peaks and mean square levels, per block of PEAK_FRAMES frames. */
export function measureWaveform(audio: AudioLike, includeEnergy: boolean) {
  const peaks = new Float32Array(Math.ceil(audio.length / PEAK_FRAMES));
  const energy = includeEnergy ? new Float32Array(peaks.length) : undefined;
  for (let c = 0; c < audio.numberOfChannels; c++) {
    const data = audio.getChannelData(c);
    for (let i = 0; i < data.length; i++) {
      const v = Math.abs(data[i]!);
      const p = (i / PEAK_FRAMES) | 0;
      if (v > peaks[p]!) peaks[p] = v;
      if (energy) energy[p] = energy[p]! + v * v;
    }
  }
  if (energy) {
    for (let i = 0; i < energy.length; i++) {
      const frames = Math.min(PEAK_FRAMES, audio.length - i * PEAK_FRAMES);
      energy[i] = energy[i]! / (frames * audio.numberOfChannels);
    }
  }
  return { peaks, energy };
}

/** Samples measured between yields: a few milliseconds of work at a time. */
const SLICE_SAMPLES = 1 << 18;
const yieldToMain = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * `measureWaveform` in slices of a few milliseconds, handing control back between them, so the
 * playback scheduler keeps running while a long file is measured (a partner's 10 MB sample used to
 * stall the tab past the look-ahead and drop notes: cross-check finding 11).
 */
export async function measureWaveformAsync(audio: AudioLike, includeEnergy: boolean) {
  const peaks = new Float32Array(Math.ceil(audio.length / PEAK_FRAMES));
  const energy = includeEnergy ? new Float32Array(peaks.length) : undefined;
  for (let c = 0; c < audio.numberOfChannels; c++) {
    const data = audio.getChannelData(c);
    for (let start = 0; start < data.length; start += SLICE_SAMPLES) {
      const end = Math.min(data.length, start + SLICE_SAMPLES);
      for (let i = start; i < end; i++) {
        const v = Math.abs(data[i]!);
        const p = (i / PEAK_FRAMES) | 0;
        if (v > peaks[p]!) peaks[p] = v;
        if (energy) energy[p] = energy[p]! + v * v;
      }
      if (end < data.length) await yieldToMain();
    }
  }
  if (energy) {
    for (let i = 0; i < energy.length; i++) {
      const frames = Math.min(PEAK_FRAMES, audio.length - i * PEAK_FRAMES);
      energy[i] = energy[i]! / (frames * audio.numberOfChannels);
    }
  }
  return { peaks, energy };
}

/** The highest absolute sample over all channels, per block of PEAK_FRAMES frames (0–1). */
export const computePeaks = (audio: AudioLike): Float32Array => measureWaveform(audio, false).peaks;

/** True when every frame is silent (or there are none): such a file is refused at import. */
export const isSilent = (peaks: Float32Array, thresholdDb = -90) => !peaks.some((p) => p > 10 ** (thresholdDb / 20));

/**
 * Where the sound starts and ends, in frames, ignoring anything quieter than `thresholdDb`
 * (FL's Trim). Rounded outwards to whole peak blocks, so nothing audible is cut.
 * Null when it is all silence.
 */
export function silenceBounds(peaks: Float32Array, lengthFrames: number, thresholdDb = -50): { start: number; end: number } | null {
  const threshold = 10 ** (thresholdDb / 20);
  let first = -1;
  let last = -1;
  for (let i = 0; i < peaks.length; i++) {
    if (peaks[i]! > threshold) {
      if (first < 0) first = i;
      last = i;
    }
  }
  if (first < 0) return null;
  return { start: first * PEAK_FRAMES, end: Math.min(lengthFrames, (last + 1) * PEAK_FRAMES) };
}
