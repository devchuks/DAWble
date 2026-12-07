/** Waveform similarity overlap-add at the original sample rate. */
export function stretchPcm(input: readonly Float32Array[], sampleRate: number, speed: number): Float32Array<ArrayBuffer>[] {
  const frames = input[0]?.length ?? 0;
  const outputFrames = Math.round(frames / speed);
  const output = input.map(() => new Float32Array(outputFrames));
  if (!frames || !outputFrames) return output;
  const window = Math.min(frames, Math.max(16, Math.round(sampleRate * 0.04)));
  const hop = Math.max(1, Math.floor(window / 2));
  const overlap = window - hop;
  const search = Math.round(sampleRate * 0.012);
  for (let ch = 0; ch < input.length; ch++) output[ch]!.set(input[ch]!.subarray(0, Math.min(window, outputFrames)));

  for (let at = hop; at < outputFrames; at += hop) {
    const expected = Math.min(frames - 1, Math.round(at * speed));
    const blend = Math.min(overlap, outputFrames - at);
    const from = alignGrain(input, output, at, expected, blend, search);
    const count = Math.min(window, outputFrames - at, frames - from);
    for (let ch = 0; ch < input.length; ch++) {
      const src = input[ch]!;
      const dst = output[ch]!;
      for (let j = 0; j < count; j++) {
        const weight = j < blend ? j / blend : 1;
        dst[at + j] = dst[at + j]! * (1 - weight) + src[from + j]! * weight;
      }
    }
  }
  return output;
}

/** Pick one input position for all channels to keep their relative phase. */
function alignGrain(
  input: readonly Float32Array[],
  output: readonly Float32Array[],
  at: number,
  expected: number,
  overlap: number,
  radius: number,
): number {
  if (overlap < 16 || !radius) return expected;
  const limit = input[0]!.length - overlap;
  const centre = Math.min(expected, limit);
  const start = Math.max(0, centre - radius);
  const end = Math.min(limit, centre + radius);
  const channels = Math.min(2, input.length);
  const score = (position: number) => {
    let dot = 0;
    let fromPower = 0;
    let toPower = 0;
    for (let ch = 0; ch < channels; ch++) {
      const from = input[ch]!;
      const to = output[ch]!;
      for (let sample = 0; sample < overlap; sample += 6) {
        const a = from[position + sample]!;
        const b = to[at + sample]!;
        dot += a * b;
        fromPower += a * a;
        toPower += b * b;
      }
    }
    const correlation = fromPower * toPower > 1e-16 ? dot / Math.sqrt(fromPower * toPower) : 0;
    return correlation - (0.012 * Math.abs(position - centre)) / radius;
  };
  let best = centre;
  let highest = score(centre);
  for (let position = start; position <= end; position += 8) {
    const next = score(position);
    if (next > highest) {
      best = position;
      highest = next;
    }
  }
  const coarse = best;
  for (let position = Math.max(start, coarse - 7); position <= Math.min(end, coarse + 7); position++) {
    const next = score(position);
    if (next > highest) {
      best = position;
      highest = next;
    }
  }
  return best;
}
