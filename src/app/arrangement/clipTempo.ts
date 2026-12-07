import { BPM_MAX, BPM_MIN, PPQ, SONG_MAX_TICKS, audioStretchMode, clipSpeedAtTempo, type AudioClip } from "../../../shared/schema";

export function tempoFromName(name: string): number | undefined {
  const bpm = Number(/(?:^|[^\d.])(\d{2,3}(?:\.\d+)?)\s*bpm\b/i.exec(name)?.[1]);
  return bpm >= BPM_MIN && bpm <= BPM_MAX ? bpm : undefined;
}

/** Pick the beat count whose implied tempo is closest to the project tempo. */
export function estimateTempo(durationMs: number, projectBpm: number): number {
  let best = projectBpm;
  let distance = Infinity;
  for (const beats of [1, 2, 4, 8, 16, 32]) {
    const bpm = beats * 60000 / durationMs;
    if (bpm < BPM_MIN || bpm > BPM_MAX) continue;
    const candidate = Math.abs(Math.log(bpm / projectBpm));
    if (candidate < distance) {
      best = bpm;
      distance = candidate;
    }
  }
  return Number(best.toFixed(2));
}

export function fitAudioClip(clip: AudioClip, sampleMs: number, sourceBpm: number, projectBpm: number) {
  const msPerTick = 60000 / (PPQ * projectBpm);
  const available = Math.max(0, sampleMs - clip.offset);
  const sourceMs = Math.min(available, clip.len * msPerTick * clipSpeedAtTempo(clip, projectBpm));
  const len = Math.max(1, Math.min(SONG_MAX_TICKS - clip.tick, Math.round(sourceMs * sourceBpm * PPQ / 60000)));
  return { len, fitTempo: sourceBpm, speed: 1, stretchMode: audioStretchMode(clip) };
}
