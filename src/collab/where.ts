/**
 * Which panel an element belongs to, for presence: partners' chips say "in Mixer" and so on.
 * Channel settings first: its window can sit over any panel.
 */
import type { PresencePanel } from "../../shared/presence";

const PANEL_OF: readonly (readonly [string, PresencePanel])[] = [
  [".chwin", "settings"],
  [".arrangement", "arrangement"],
  [".sequencer", "sequencer"],
  [".pianoroll", "pianoroll"],
  [".mixer", "mixer"],
  [".browser, .browser-strip", "browser"],
  [".patternpanel, .patternpanel-strip", "patterns"],
];

export function panelOf(el: Element | null): PresencePanel | null {
  if (!el) return null;
  for (const [selector, panel] of PANEL_OF) if (el.closest(selector)) return panel;
  return null;
}

/** How a partner's chip names the panel. */
export const PANEL_NAMES: Readonly<Record<PresencePanel, string>> = {
  arrangement: "Arrangement",
  sequencer: "Sequencer",
  pianoroll: "Piano Roll",
  mixer: "Mixer",
  browser: "Browser",
  patterns: "Patterns",
  settings: "Channel settings",
};
