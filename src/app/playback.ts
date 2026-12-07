/**
 * React hooks over the audio engine. Playhead positions are read in an animation frame and
 * never stored in the project; only the small components that show them re-render.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { engine, type TransportState } from "../audio/engine";
import { SONG_ID } from "../audio/program";

export function useTransport(): TransportState {
  return useSyncExternalStore(
    (l) => engine.onChange(l),
    () => engine.transport,
  );
}

/** Where a pattern sits in the song: its clips and its own length. */
export interface SongPlacement {
  readonly clips: readonly { readonly tick: number; readonly len: number }[];
  readonly loopTicks: number;
}

/**
 * The tick inside a pattern for a song position: inside one of its clips, the position within
 * that pass of the pattern; elsewhere null (the song isn't playing this pattern there).
 */
export function patternTickInSong(pos: number, placement: SongPlacement): number | null {
  for (const c of placement.clips) if (pos >= c.tick && pos < c.tick + c.len) return (pos - c.tick) % placement.loopTicks;
  return null;
}

/**
 * Calls `onFrame` with the loop tick for `patternId`: every animation frame while it plays,
 * once with the frozen position while it's paused, and with null when it's stopped or something
 * else is playing. Pass SONG_ID to follow the song. With `song`, a pattern also follows the song
 * while it plays one of that pattern's clips (as FL's Piano Roll does in Song mode).
 * For drawing playheads without React re-renders.
 */
export function usePlayheadFrame(
  patternId: string | null,
  onFrame: (tick: number | null) => void,
  song?: SongPlacement,
) {
  const transport = useTransport();
  const inSong = patternId !== null && patternId !== SONG_ID && transport.song && song !== undefined;
  // SONG_ID follows the song (Song mode); a pattern id follows that pattern (Pattern mode).
  const mine =
    patternId !== null && (patternId === SONG_ID ? transport.song : transport.patternId === patternId || inSong);
  const mode = mine ? transport.state : "stopped";
  const callback = useRef(onFrame);
  callback.current = onFrame;
  const placement = useRef(song);
  placement.current = song;
  useEffect(() => {
    const read = () => {
      const pos = engine.positionTick();
      return inSong && pos !== null && placement.current ? patternTickInSong(pos, placement.current) : pos;
    };
    if (mode === "paused") {
      callback.current(read());
      return;
    }
    if (mode !== "playing") {
      callback.current(null);
      return;
    }
    let frame = 0;
    const loop = () => {
      callback.current(read());
      frame = requestAnimationFrame(loop);
    };
    frame = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(frame);
  }, [mode, transport, inSong]);
}

/** Loop tick quantised to `every` ticks, as React state (changes a few times per beat at most). */
export function useQuantisedTick(patternId: string | null, every: number, song?: SongPlacement): number | null {
  const [value, setValue] = useState<number | null>(null);
  usePlayheadFrame(
    patternId,
    (tick) => {
      const q = tick === null ? null : Math.floor(tick / every);
      setValue((v) => (v === q ? v : q));
    },
    song,
  );
  return value;
}
