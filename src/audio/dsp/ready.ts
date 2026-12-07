/**
 * Which audio contexts have DAWble's own processors (./worklet.ts) loaded. The mixer and the
 * effects use them where loaded, and fall back to the browser's built-in nodes where not (a
 * browser without AudioWorklet, or a context the loader hasn't run on).
 */
const loaded = new WeakSet<BaseAudioContext>();

export const markDspLoaded = (ctx: BaseAudioContext) => void loaded.add(ctx);
export const dspLoaded = (ctx: BaseAudioContext) => loaded.has(ctx);
