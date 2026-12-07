/**
 * Loads DAWble's own processors (./worklet.ts) into an audio context, live or offline, before its
 * mixer is built. If loading fails, the context keeps the built-in nodes (./ready.ts).
 */
import workletUrl from "./worklet.ts?worker&url";
import { markDspLoaded } from "./ready";

export async function loadDsp(ctx: BaseAudioContext): Promise<void> {
  try {
    await ctx.audioWorklet.addModule(workletUrl);
    markDspLoaded(ctx);
  } catch (e) {
    console.warn("DAWble's audio processors didn't load; using the browser's built-in compressor and meters", e);
  }
}
