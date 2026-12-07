/**
 * Hint bar data. Any element can describe itself with `data-hint` (name · value) and
 * `data-hint-keys` (what the mouse and keys do). The hint bar reads the element under the
 * pointer or keyboard focus, so controls don't need to know the hint bar exists.
 */
export interface HintProps {
  "data-hint": string;
  "data-hint-keys"?: string;
}

export const hint = (text: string, keys?: string): HintProps =>
  keys ? { "data-hint": text, "data-hint-keys": keys } : { "data-hint": text };

/** Collaboration and undo events shown in the hint bar ("Undid: Add 3 steps"). */
export interface HintEvent {
  readonly text: string;
  readonly action?: { readonly label: string; readonly run: () => void };
}

type Listener = (event: HintEvent | null) => void;
const listeners = new Set<Listener>();

export function announce(event: HintEvent | null) {
  listeners.forEach((l) => l(event));
}

export function onAnnounce(listener: Listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
