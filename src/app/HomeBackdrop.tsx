/**
 * The start page's background: a large step sequencer seen at an angle, in the channel colours,
 * with a beat playing across it (a playhead sweeps the bar and lit steps flash as it passes).
 * Decoration only: hidden from screen readers, and still when the system asks for less motion.
 */
import type { CSSProperties } from "react";

const ROWS = 8;
const STEPS = 32;
/** A beat to show: per row, the lit steps (kick, clap, hats, 808, keys, ...). */
const BEAT: readonly (readonly number[])[] = [
  [0, 6, 8, 16, 22, 24, 27],
  [4, 12, 20, 28],
  [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30],
  [0, 7, 10, 16, 23, 26],
  [0, 3, 6, 14, 16, 19, 22, 30],
  [2, 10, 18, 26],
  [8, 9, 24, 25, 29],
  [12, 15, 28, 31],
];
/** Seconds for one pass (32 steps at 120 BPM). */
const LOOP_S = 4;

export function HomeBackdrop() {
  return (
    <div className="home-backdrop" aria-hidden="true">
      <div className="home-grid" style={{ "--loop": `${LOOP_S}s`, "--steps": STEPS } as CSSProperties}>
        {Array.from({ length: ROWS }, (_, r) => (
          <div className="home-row" key={r} style={{ "--ch": `var(--ch-${r})` } as CSSProperties}>
            {Array.from({ length: STEPS }, (_, s) => {
              const lit = BEAT[r]!.includes(s);
              return (
                <span
                  key={s}
                  className="home-step"
                  data-lit={lit || undefined}
                  data-beat={s % 4 === 0 || undefined}
                  style={lit ? ({ animationDelay: `${(s / STEPS) * LOOP_S}s` } as CSSProperties) : undefined}
                />
              );
            })}
          </div>
        ))}
        <span className="home-playhead" />
      </div>
    </div>
  );
}
