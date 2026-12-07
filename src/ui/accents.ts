/**
 * Colours for icon buttons that switch something on and off (from the channel palette): the
 * top-bar panel buttons and the Piano Roll tools. Off, the icon shows its colour faintly; on, the
 * button fills with it (controls.css, .toolbtn[data-accent]), so you can tell at a glance.
 */
export const PANEL_ACCENTS = {
  arrangement: "var(--ch-6)",
  sequencer: "var(--ch-0)",
  piano: "var(--ch-4)",
  mixer: "var(--ch-2)",
  browser: "var(--ch-5)",
  patterns: "var(--ch-7)",
} as const;

/** Piano Roll tools, each in its own colour. */
export const TOOL_ACCENTS = {
  draw: "var(--ch-4)",
  paint: "var(--ch-9)",
  delete: "var(--ch-1)",
  mute: "var(--ch-11)",
  slice: "var(--ch-8)",
  select: "var(--ch-6)",
  slip: "var(--ch-3)",
} as const;
