/**
 * DAWble's own glyph set: every button gets one (docs/09-ui-design.md §6; widened from transport and tools on 28 Nov 2026).
 * Drawn on a 16px grid, 1.5px stroke, using currentColor.
 */
import type { SVGProps } from "react";

type GlyphProps = SVGProps<SVGSVGElement>;

function Glyph({ children, ...rest }: GlyphProps) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      aria-hidden="true"
      focusable="false"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinejoin="round"
      {...rest}
    >
      {children}
    </svg>
  );
}

export const ToStartGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <path d="M3.75 3.5v9" />
    <path d="M12.5 3.75 6 8l6.5 4.25z" fill="currentColor" />
  </Glyph>
);

/** A folder in the sound browser, closed. */
export const FolderGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <path d="M1.75 4.25v8.5h12.5v-7H8L6.5 4.25z" fill="currentColor" fillOpacity="0.35" />
  </Glyph>
);

/** A folder in the sound browser, open. */
export const FolderOpenGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <path d="M1.75 12.75v-8.5H6.5L8 5.75h5.25v1.5" />
    <path d="M1.75 12.75 4 7.25h10.75l-2.25 5.5z" fill="currentColor" fillOpacity="0.35" />
  </Glyph>
);

/** Opens and closes a folder: points right when closed, down when open (rotated in CSS). */
export const ChevronGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <path d="m6 4 4 4-4 4" strokeLinecap="round" />
  </Glyph>
);

/** A sound file in the sound browser. */
export const SoundGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <path d="M2 8h1.5M5 5v6M8 3v10M11 5.5v5M14 8h-1" strokeLinecap="round" />
  </Glyph>
);

/** The Mixer's level display as a scrolling waveform. */
export const WaveformGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <path d="M2 8h1.5l1.5-4 2 8 2-10 2 9 1.5-3H14" strokeLinecap="round" />
  </Glyph>
);

/** The Mixer's level display as peak meters. */
export const MetersGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <rect x="3" y="7" width="3" height="6.5" fill="currentColor" stroke="none" />
    <rect x="10" y="3.5" width="3" height="10" fill="currentColor" stroke="none" />
    <path d="M2.5 4.5h4M9.5 1.75h4" />
  </Glyph>
);

export const StopGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <rect x="4" y="4" width="8" height="8" fill="currentColor" stroke="none" />
  </Glyph>
);

export const PlayGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <path d="M4.75 3.25v9.5L12.75 8z" fill="currentColor" />
  </Glyph>
);

export const PauseGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <rect x="4" y="3.5" width="2.75" height="9" fill="currentColor" stroke="none" />
    <rect x="9.25" y="3.5" width="2.75" height="9" fill="currentColor" stroke="none" />
  </Glyph>
);

export const RecordGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <circle cx="8" cy="8" r="4.25" fill="currentColor" stroke="none" />
  </Glyph>
);

export const LoopGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <path d="M2.75 7V6a2 2 0 0 1 2-2h7.5" />
    <path d="M10.5 2.25 12.25 4 10.5 5.75" />
    <path d="M13.25 9v1a2 2 0 0 1-2 2h-7.5" />
    <path d="M5.5 13.75 3.75 12 5.5 10.25" />
  </Glyph>
);

export const DrawGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <path d="M3 13l.75-3.25L10.5 3l2.5 2.5-6.75 6.75z" />
    <path d="M9 4.5 11.5 7" />
  </Glyph>
);

/** A brush: the Paint tool drags out a row of notes, one per snap. */
export const PaintGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <path d="M13 3 8 8" />
    <path d="M8.5 7.5 9.5 8.5" />
    <path d="M7.25 8.75c-1.5-.5-3 .5-3 2.25 0 1.25-.75 1.75-1.5 2 2.5.75 5.25 0 5-2.5z" />
  </Glyph>
);

export const SelectGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <path d="M4 2.75v9.5l2.6-2.35 1.75 3.6 1.6-.8-1.75-3.55H12z" />
  </Glyph>
);

/** A cross: closes a panel (it opens again from the top bar). */
export const CloseGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <path d="M4 4l8 8M12 4l-8 8" />
  </Glyph>
);

/** An eraser: the Delete tool removes the notes it touches. */
export const DeleteGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <path d="M6.25 13.25 2.75 9.75 9.5 3l3.75 3.75-6.5 6.5z" />
    <path d="M6 6.5 9.75 10.25" />
    <path d="M6.25 13.25H13" />
  </Glyph>
);

/** A note with a line through it: the Mute tool silences notes without removing them. */
export const MuteGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <rect x="2.75" y="5.75" width="10.5" height="4.5" />
    <path d="M3 13 13 3" />
  </Glyph>
);

/** A note cut in two: the Slice tool splits notes where you drag. */
export const SliceGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <path d="M2.75 5.75h3.5v4.5h-3.5z" />
    <path d="M9.75 5.75h3.5v4.5h-3.5z" />
    <path d="M8 2v12" strokeDasharray="1.5 1.5" />
  </Glyph>
);

// ---------- Panels and windows (28 Nov 2026: an icon on every button) ----------

/** Clips on lanes: the Arrangement (FL's Playlist). */
export const ArrangementGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <path d="M2.5 4.25h4.5M9 4.25h4.5M2.5 8h2.5M7 8h6.5M2.5 11.75h7M11.5 11.75h2" strokeLinecap="round" />
  </Glyph>
);

/** Rows of steps: the Sequencer (FL's Channel rack). */
export const SequencerGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <rect x="2.5" y="2.75" width="11" height="2.5" rx="0.5" />
    <rect x="2.5" y="6.75" width="11" height="2.5" rx="0.5" />
    <rect x="2.5" y="10.75" width="11" height="2.5" rx="0.5" />
  </Glyph>
);

/** Keys on the side of a grid: the Piano Roll. */
export const PianoRollGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <rect x="2.5" y="2.75" width="11" height="10.5" rx="0.75" />
    <path d="M5.5 2.75v10.5M5.5 5.5h-3M5.5 8.25h-3M5.5 11h-3M8 6h3.5M9.5 9.5h2.5" />
  </Glyph>
);

/** A list with a marker: the pattern list. */
export const PatternsGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <path d="M6 4.25h7.5M6 8h7.5M6 11.75h7.5" strokeLinecap="round" />
    <rect x="2.25" y="3.25" width="2" height="2" fill="currentColor" stroke="none" />
    <rect x="2.25" y="7" width="2" height="2" fill="currentColor" stroke="none" />
    <rect x="2.25" y="10.75" width="2" height="2" fill="currentColor" stroke="none" />
  </Glyph>
);

/** An arrow into a tray: export (download) a file. */
export const ExportGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <path d="M8 2.5v7.5M5 7l3 3 3-3" strokeLinecap="round" />
    <path d="M2.75 10.5v2.75h10.5V10.5" />
  </Glyph>
);

/** Four corners pointing out: full screen. */
export const FullscreenGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <path d="M2.75 6V2.75H6M10 2.75h3.25V6M13.25 10v3.25H10M6 13.25H2.75V10" />
  </Glyph>
);

/** Four corners pointing in: leave full screen. */
export const ExitFullscreenGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <path d="M6 2.75V6H2.75M13.25 6H10V2.75M10 13.25V10h3.25M2.75 10H6v3.25" />
  </Glyph>
);

/** A half-filled circle: the theme. */
export const ThemeGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <circle cx="8" cy="8" r="5.25" />
    <path d="M8 2.75a5.25 5.25 0 0 0 0 10.5z" fill="currentColor" />
  </Glyph>
);

/** A person with a plus: invite someone. */
export const InviteGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <circle cx="6.25" cy="5.5" r="2.5" />
    <path d="M2 13.25c.5-2.4 2.1-3.5 4.25-3.5s3.75 1.1 4.25 3.5M12.25 4.5v4M10.25 6.5h4" strokeLinecap="round" />
  </Glyph>
);

/** An arrow out of a door: leave the project. */
export const LeaveGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <path d="M9.5 2.75H3.25v10.5H9.5" />
    <path d="M7 8h6.5M11 5.5 13.5 8 11 10.5" strokeLinecap="round" />
  </Glyph>
);

/** Two linked rings: play together. */
export const TogetherGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <circle cx="6" cy="8" r="3.25" />
    <circle cx="10" cy="8" r="3.25" />
  </Glyph>
);

/** A window with an arrow out: float a panel. */
export const FloatGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <path d="M7 3.25H2.75v10h10V9" />
    <path d="M9.5 2.75h3.75V6.5M13.25 2.75 7.5 8.5" strokeLinecap="round" />
  </Glyph>
);

/** A window with an arrow in: dock a panel. */
export const DockGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <path d="M7 3.25H2.75v10h10V9" />
    <path d="M8 4.5V8h3.5M8 8l5.25-5.25" strokeLinecap="round" />
  </Glyph>
);

/** A frame with arrows out: maximise a panel. */
export const MaximiseGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <rect x="2.75" y="2.75" width="10.5" height="10.5" rx="0.75" />
    <path d="M5.5 8V5.5H8M10.5 8v2.5H8" strokeLinecap="round" />
  </Glyph>
);

/** A frame with arrows in: restore a maximised panel. */
export const RestoreGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <rect x="2.75" y="2.75" width="10.5" height="10.5" rx="0.75" />
    <path d="M5.5 7.5H7.5V5.5M10.5 8.5H8.5v2" strokeLinecap="round" />
  </Glyph>
);

/** A plus: add or create. */
export const PlusGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <path d="M8 3v10M3 8h10" strokeLinecap="round" />
  </Glyph>
);

/** A minus. */
export const MinusGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <path d="M3 8h10" strokeLinecap="round" />
  </Glyph>
);

/** A panel edge with an arrow: hide a side panel. */
export const HideGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <path d="M12.75 2.75v10.5" />
    <path d="M3 8h7M7.5 5.5 10 8l-2.5 2.5" strokeLinecap="round" />
  </Glyph>
);

/** A magnifier with a plus: zoom in. */
export const ZoomInGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <circle cx="7" cy="7" r="4.25" />
    <path d="M10.25 10.25 13.5 13.5M5 7h4M7 5v4" strokeLinecap="round" />
  </Glyph>
);

/** A magnifier with a minus: zoom out. */
export const ZoomOutGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <circle cx="7" cy="7" r="4.25" />
    <path d="M10.25 10.25 13.5 13.5M5 7h4" strokeLinecap="round" />
  </Glyph>
);

/** Rows pulled apart: taller rows. */
export const TallerRowsGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <path d="M2.75 8h10.5M8 2.5v3M8 10.5v3M6 4l2-1.75L10 4M6 12l2 1.75L10 12" strokeLinecap="round" />
  </Glyph>
);

/** Rows pushed together: shorter rows. */
export const ShorterRowsGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <path d="M2.75 8h10.5M8 2.5v3M8 10.5v3M6 3.75 8 5.5l2-1.75M6 12.25l2-1.75 2 1.75" strokeLinecap="round" />
  </Glyph>
);

/** Outlined notes behind a solid one: ghost notes from other channels. */
export const GhostsGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <rect x="2.75" y="3.25" width="6" height="3" strokeDasharray="1.5 1.25" />
    <rect x="7.25" y="9.75" width="6" height="3" fill="currentColor" stroke="none" />
  </Glyph>
);

/** Slide notes: a note with a rising ramp into the next. */
export const SlideGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <rect x="1.75" y="9.75" width="5" height="3" />
    <path d="M7.25 11.25 13.5 4.75" strokeLinecap="round" />
    <path d="M10.75 4.75h2.75v2.75" strokeLinecap="round" />
  </Glyph>
);

/** The Piano Roll's Tools menu: a wrench. */
export const ToolsGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <path d="M10.5 2.5a3 3 0 0 0-3.1 3.9L2.75 11a1.2 1.2 0 0 0 1.7 1.7l4.6-4.6a3 3 0 0 0 3.9-3.1l-1.8 1.8-1.7-.4-.4-1.7z" strokeLinejoin="round" />
  </Glyph>
);

/** A small down chevron: opens a menu. */
export const MenuGlyph = (p: GlyphProps) => (
  <Glyph {...p} width="10" height="10" viewBox="0 0 10 10">
    <path d="M2.5 3.75 5 6.25l2.5-2.5" strokeLinecap="round" />
  </Glyph>
);

/** Three faders: the Mixer. */
export const MixerGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <path d="M4 2.5v11M8 2.5v11M12 2.5v11" strokeLinecap="round" />
    <rect x="2.5" y="8.25" width="3" height="2" rx="0.5" fill="currentColor" />
    <rect x="6.5" y="4.5" width="3" height="2" rx="0.5" fill="currentColor" />
    <rect x="10.5" y="9.75" width="3" height="2" rx="0.5" fill="currentColor" />
  </Glyph>
);

/** A magnet: snap to scale. */
export const MagnetGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <path d="M4 3v5a4 4 0 0 0 8 0V3" />
    <path d="M4 3h2.5M9.5 3H12M4 5.5h2.5M9.5 5.5H12" />
  </Glyph>
);

/** Notes moved onto the lines of a scale: Fit to key. */
export const FitKeyGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <path d="M2.5 4.5h11M2.5 11.5h11" strokeDasharray="1.5 1.5" />
    <rect x="3.5" y="3.25" width="4" height="2.5" fill="currentColor" stroke="none" />
    <rect x="9" y="10.25" width="4" height="2.5" fill="currentColor" stroke="none" />
    <path d="M11 6.5v2.25M10 7.75l1 1 1-1" strokeLinecap="round" />
  </Glyph>
);

export const FitViewGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <path d="M2.5 6V2.5H6m4 0h3.5V6m0 4v3.5H10m-4 0H2.5V10M5.5 6.5h5m-5 3h5" />
  </Glyph>
);

/** A wave pulled out by arrows: stretch audio. */
/** Slip: the content slides inside a clip that stays put. */
export const SlipGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <rect x="1.75" y="4" width="12.5" height="8" rx="1" />
    <path d="M5 8h6M6.5 6.5 5 8l1.5 1.5M9.5 6.5 11 8l-1.5 1.5" strokeLinecap="round" />
  </Glyph>
);

export const StretchGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <path d="M5 8c.75-2.5 1.5-2.5 2.25 0s1.5 2.5 2.25 0" />
    <path d="M1.75 8h1.5M12.75 8h1.5M2.75 6 1.25 8l1.5 2M13.25 6l1.5 2-1.5 2" strokeLinecap="round" />
  </Glyph>
);
