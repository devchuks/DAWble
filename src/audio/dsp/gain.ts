/**
 * The compressor's gain computer, shared by the effect picture (`compOutDb` in
 * ../effects/curves.ts) and the compressor that processes the sound (./worklet.ts), so what is
 * drawn is what is heard (effects cross-check change 1: Chrome's own compressor added a hidden
 * makeup gain of up to about 15 dB and bent its knee differently from the picture).
 *
 * A quadratic knee centred on the threshold, `knee` dB wide, then the ratio line through the
 * threshold. No makeup here: the Makeup knob is a separate gain after the compressor.
 */
export function compGainDb(inDb: number, threshold: number, ratio: number, knee: number): number {
  const over = inDb - threshold;
  if (2 * over < -knee) return 0;
  if (2 * Math.abs(over) <= knee) return ((1 / ratio - 1) * (over + knee / 2) ** 2) / (2 * knee);
  return threshold + over / ratio - inDb;
}

/** The master limiter's ceiling: sample peaks never go above it (-1 dBFS). */
export const LIMITER_CEILING_DB = -1;
/** How far the limiter looks ahead, so it is already turned down when a peak arrives. */
export const LIMITER_LOOKAHEAD_S = 0.005;
/** How fast the limiter lets the level back up after a peak. */
export const LIMITER_RELEASE_S = 0.2;
