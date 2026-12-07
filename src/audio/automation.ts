/**
 * Automation playback (docs/06-audio-engine.md#automation): where each target's curve is at a
 * song position. Live, the engine steers each target toward its value just ahead of the
 * playhead every scheduler tick; a render draws the whole curve as ramps.
 */
import { fromUnit, parseAutoTarget, targetSpec, valueAt, type AutoTarget } from "../../shared/automation";
import type { ChannelInfo } from "../../shared/schema";
import type { AutoEvent } from "./program";
import type { Mixer } from "./mixer";

/** Each automated target's value (its own units) at loop position `pos`; later clips win. */
export function automationAt(events: readonly AutoEvent[], pos: number, mixer: Mixer): Map<string, { t: AutoTarget; value: number }> {
  const out = new Map<string, { t: AutoTarget; value: number }>();
  for (const ev of events) {
    if (pos < ev.tick || pos >= ev.tick + ev.len) continue;
    const t = parseAutoTarget(ev.target);
    const spec = t && targetSpec(t, t.kind === "effect" ? mixer.effectIn(t.n, t.slot) : null);
    if (!t || !spec) continue;
    out.set(ev.target, { t, value: fromUnit(spec, valueAt(ev.points, pos - ev.tick)) });
  }
  return out;
}

/** Ticks between ramp points when a render draws a curve: a 64th note. */
const RENDER_STEP_TICKS = 60;

/**
 * Draws the automation in [0, loop) as ramps on an offline mixer, every 64th note, with the same
 * rule as live playback (`automationAt`: where clips overlap on one target, the later clip wins).
 * Drawing each clip's own ramps made overlapping clips zig-zag between them (cross-check finding 18).
 */
export function renderAutomation(
  events: readonly AutoEvent[],
  loop: number,
  tps: number,
  mixer: Mixer,
  channel: (ch: number) => ChannelInfo | null,
) {
  if (!events.length) return;
  const started = new Set<string>();
  // Each clip's start and end exactly, plus a point every 64th note.
  const ticks = new Set<number>();
  for (const ev of events) {
    ticks.add(ev.tick);
    ticks.add(Math.max(ev.tick, Math.min(ev.tick + ev.len, loop) - 1));
  }
  for (let tick = 0; tick < loop; tick += RENDER_STEP_TICKS) ticks.add(tick);
  for (const tick of [...ticks].filter((t) => t >= 0 && t < loop).sort((a, b) => a - b)) {
    for (const [target, { t, value }] of automationAt(events, tick, mixer)) {
      const ch = t.kind === "channel" ? channel(t.ch) : null;
      mixer.automate(t, value, tick / tps, started.has(target) ? "ramp" : "jump", ch);
      started.add(target);
    }
  }
}
