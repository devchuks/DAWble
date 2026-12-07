/**
 * A clock shared by both browsers in play-together mode: the server's.
 *
 * Each sample asks the server for its time and assumes it was read halfway through the round
 * trip. The sample with the shortest round trip is the most accurate (least room for a delay on
 * one leg), so we take several and keep that one. The error is at most half its round trip.
 */
const SAMPLES = 6;

let offset: number | null = null; // server ms minus performance.now()
let error = Infinity;
let measuring: Promise<void> | null = null;

async function sample(): Promise<{ offset: number; rtt: number } | null> {
  const sent = performance.now();
  try {
    const res = await fetch("/api/time", { cache: "no-store" });
    const { now } = (await res.json()) as { now: number };
    const received = performance.now();
    return { offset: now - (sent + received) / 2, rtt: received - sent };
  } catch {
    return null;
  }
}

/** Measures (or re-measures) the offset to the server clock. */
export function syncClock(): Promise<void> {
  measuring ??= (async () => {
    let best: { offset: number; rtt: number } | null = null;
    for (let i = 0; i < SAMPLES; i++) {
      const s = await sample();
      if (s && (!best || s.rtt < best.rtt)) best = s;
    }
    if (best && best.rtt / 2 <= error * 2) {
      offset = best.offset;
      error = best.rtt / 2;
    }
  })().finally(() => {
    measuring = null;
  });
  return measuring;
}

/** Server time now, in ms; falls back to this device's clock before the first measurement. */
export const serverNow = () => performance.now() + (offset ?? Date.now() - performance.now());

/** Converts a server time to performance.now() time on this device. */
export const toLocal = (serverMs: number) => serverMs - (serverNow() - performance.now());

/** Worst-case error of the current measurement, in ms (Infinity before the first). */
export const clockError = () => error;
