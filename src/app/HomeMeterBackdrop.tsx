/**
 * The start page's background below the first screen: a row of mixer level meters seen at an
 * angle along the bottom of the window, in the channel colours, moving as if a song were playing
 * (the first screen's backdrop is the Sequencer in the same view). It stays in view while the page
 * scrolls past. Decoration only: hidden from screen readers, and still when the system asks for
 * less motion.
 */
import type { CSSProperties } from "react";

const METERS = 40;

export function HomeMeterBackdrop() {
  return (
    <div className="home-meters" aria-hidden="true">
      <div className="home-meters-view">
        <div className="home-meters-row">
          {Array.from({ length: METERS }, (_, i) => (
            <span
              key={i}
              className="home-meter"
              data-motion={i % 4}
              style={
                {
                  "--ch": `var(--ch-${(i * 5) % 12})`,
                  animationDelay: `${-((i * 0.37) % 1.7).toFixed(2)}s`,
                } as CSSProperties
              }
            />
          ))}
        </div>
      </div>
    </div>
  );
}
