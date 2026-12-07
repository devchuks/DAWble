/**
 * Changes that make canvas drawings stale without any edit or resize (cross-check finding 29):
 * the window moving to a screen with another pixel density (a 150 % monitor), and the web fonts
 * arriving after the first draw (key names drawn in a fallback font). Editors redraw when the
 * version changes.
 */
import { useSyncExternalStore } from "react";

let version = 0;
const listeners = new Set<() => void>();
const bump = () => {
  version++;
  listeners.forEach((l) => l());
};

function watchDensity() {
  // matchMedia for the current density fires once when it stops matching; then watch the new one.
  const query = matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
  query.addEventListener(
    "change",
    () => {
      bump();
      watchDensity();
    },
    { once: true },
  );
}

if (typeof window !== "undefined") {
  watchDensity();
  void document.fonts?.ready.then(bump);
  document.fonts?.addEventListener?.("loadingdone", bump);
}

/** A number that changes whenever canvases should be redrawn for the screen (density or fonts). */
export const useDisplayVersion = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => version,
  );

/**
 * The centre of the device pixel nearest `n` (CSS pixels): a 1-pixel line drawn there is sharp at
 * 125 % and 150 % scaling too (Math.round(n) + 0.5 lands between device pixels there).
 */
export const crisp = (n: number, dpr = window.devicePixelRatio || 1) => (Math.round(n * dpr - 0.5) + 0.5) / dpr;
