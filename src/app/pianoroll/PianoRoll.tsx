/**
 * Piano Roll (docs/09-ui-design.md §8).
 *
 * Mouse: left-click adds (Draw) or selects (Select); Paint drags out one note per snap (rolls);
 * Delete erases what it touches; Mute toggles mute on what it touches; Slice cuts notes where you
 * press, through every row you drag across; Shift+drag on empty grid (Draw) sets a new note's
 * length; drag moves; drag a note's end resizes; right-click or right-drag deletes; Alt turns off snap;
 * Ctrl/Cmd+drag draws a selection box; Alt+wheel changes velocity; Ctrl/Cmd+wheel (or a trackpad
 * pinch) zooms the width around the mouse, as do the zoom buttons and the overview bar's edges;
 * middle-drag pans; click or drag in the ruler moves the playhead. Dragging near an edge scrolls.
 * Keys (FL Studio's): Delete, Ctrl+A select all, Ctrl+D deselect, Ctrl+C/X/V copy/cut/paste, Ctrl+B
 * duplicate to the right, Ctrl+Q quantize starts to the snap, Ctrl+L legato, Shift+Up/Down
 * transposes a semitone, Ctrl/Cmd+Up/Down transposes an octave. PgUp/PgDn zoom, Esc deselects.
 * Since 30 Nov 2026 (FL's): double-click a note for its properties (a ghost note: switch to its
 * channel); Ctrl+G glue, Ctrl+U chop, Alt+Q the Quantize window, Shift+Q quantize starts only (Ctrl+Q
 * starts and ends); Alt+V ghosts; Shift+1–5 zoom presets. The Tools menu has Chord stamp,
 * Arpeggiate, Strum, Randomize, Flip, Glue, Chop and Quantize. The lane under the grid shows
 * velocity, pan or fine pitch, and its top edge drags to resize it. Slide makes new notes slide notes.
 * Ctrl+Shift+wheel (or the Rows − / + buttons) changes the row height; tall rows label every key.
 * Scale and Key set the project's key (shared): rows outside the scale are shaded darker and the
 * root lighter, as FL Studio's scale highlighting. With no scale, all rows look alike.
 *
 * Every gesture is committed once, on release, as one command (one edit, one undo step).
 * Gesture previews live in refs and are drawn straight to the canvas, not through React.
 */
import { groupLimit } from "../groupMove";
import { TOOL_ACCENTS } from "../../ui/accents";
import { useTheme } from "../../ui/theme";
import { WindowButtons, type WindowControls } from "../PanelSlot";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type WheelEvent,
} from "react";
import {
  BAR_TICKS,
  MAX_PATTERN_TICKS,
  PITCH_MAX,
  STEP_TICKS,
  ROOT_NAMES,
  SCALES,
  VEL_DEFAULT,
  type ChannelIndex,
  type ChannelInfo,
  type Note,
  type ProjectKey,
} from "../../../shared/schema";
import type { PatternSnapshot } from "../../../shared/doc";
import type { Commands, NotePatch } from "../../../shared/commands";
import { ToolButton, TransportButton } from "../../ui/ToolButton";
import {
  DeleteGlyph,
  DrawGlyph,
  GhostsGlyph,
  MagnetGlyph,
  FitViewGlyph,
  MuteGlyph,
  PaintGlyph,
  PlayGlyph,
  SelectGlyph,
  ShorterRowsGlyph,
  SliceGlyph,
  SlideGlyph,
  TallerRowsGlyph,
  ToolsGlyph,
  ZoomInGlyph,
  ZoomOutGlyph,
} from "../../ui/icons";
import { announce, hint } from "../../ui/hint";
import { engine } from "../../audio/engine";
import { usePlayheadFrame, type SongPlacement } from "../playback";
import { heldBy, usePeersBy, type Peer, type PresenceClient } from "../../collab/presence";
import { drawGrid, drawNotes, prepare, readPalette, type Palette } from "./draw";
import {
  DEFAULT_SNAP,
  resolveSnap,
  snapEdgeDelta,
  KEYS_W,
  RESIZE_PX,
  ROW_H,
  ROW_H_KEY,
  ROW_H_MAX,
  ROW_H_MIN,
  RULER_H,
  contentHeight,
  SNAPS,
  noteRect,
  pitchName,
  pitchOfY,
  positionLabel,
  snapDown,
  snapRound,
  tickOfX,
  xOfTick,
  type View, snapToScale } from "./geometry";
import { edgeSpeed } from "../../ui/edgeScroll";
import { toolCursor } from "../../ui/cursors";
import { useDisplayVersion } from "../../ui/display";
import { usePartnerHighlights } from "../../ui/theme";
import { Menu } from "../../ui/Menu";
import { FINE_MAX, NOTE_PAN_MAX } from "../../../shared/schema";
import { arpeggiate, chop, chordPitches, CHORDS, flip, glue, quantize, randomize, strum, type Entry, type NewNote as NewNoteT } from "./noteTools";
import { ArpDialog, NotePropsDialog, QuantizeDialog, RandomDialog, StrumDialog, TOOL_GRIDS, type NoteEdit } from "./NoteDialogs";

/** What the lane under the grid shows and edits (FL's event lanes). */
type LaneKind = "vel" | "pan" | "fine";
const LANES: readonly { id: LaneKind; name: string }[] = [
  { id: "vel", name: "Velocity" },
  { id: "pan", name: "Pan" },
  { id: "fine", name: "Fine pitch" },
];
const LANE_H_KEY = "dawble:pianoroll:laneH";
const LANE_H_MIN = 40;
const LANE_H_MAX = 240;
const readLaneH = () => {
  try {
    const v = Number(localStorage.getItem(LANE_H_KEY));
    return Number.isFinite(v) && v >= LANE_H_MIN && v <= LANE_H_MAX ? v : 72;
  } catch {
    return 72;
  }
};
/** A note's value in a lane, and the lane's range. */
const laneValue = (n: Note, kind: LaneKind) => (kind === "vel" ? n.vel : kind === "pan" ? (n.pan ?? 0) : (n.fine ?? 0));
const laneRange = (kind: LaneKind): readonly [number, number] => (kind === "vel" ? [1, 127] : kind === "pan" ? [-NOTE_PAN_MAX, NOTE_PAN_MAX] : [-FINE_MAX, FINE_MAX]);
/** The lane's y for a value, and the value at a y, for a lane `h` pixels tall. */
const laneY = (value: number, kind: LaneKind, h: number) => {
  const [lo, hi] = laneRange(kind);
  return h - 4 - ((h - 10) * (value - lo)) / (hi - lo);
};
const laneValueAt = (y: number, kind: LaneKind, h: number) => {
  const [lo, hi] = laneRange(kind);
  return Math.min(hi, Math.max(lo, Math.round(lo + ((h - 4 - y) / (h - 10)) * (hi - lo))));
};
/** Zoom presets (Shift+1–5): the loop fits, then 2×, 4×, 8× and 16×. */
const ZOOM_PRESETS = [1, 2, 4, 8, 16];

type Dialog =
  | { kind: "props"; id: string; ids: string[] }
  | { kind: "quantize" }
  | { kind: "arp" }
  | { kind: "strum" }
  | { kind: "random" };

export type Tool = "draw" | "paint" | "delete" | "mute" | "slice" | "select";

interface PianoRollProps {
  layoutRevision: number;
  pattern: PatternSnapshot | undefined;
  channel: ChannelIndex;
  onChannel: (ch: ChannelIndex) => void;
  tool: Tool;
  onTool: (tool: Tool) => void;
  commands: Commands;
  /** Float/Dock and Maximise. */
  win: WindowControls;
  /** Partners in the room (empty for a device project). */
  peers: readonly Peer[];
  /** Where to publish our holds and drags; absent for a device project. */
  presence?: PresenceClient;
  /** Every channel (deleted ones flagged): names, colours, instruments. */
  channels: readonly ChannelInfo[];
  /** The project's key and scale (shared), for row shading; null = none. */
  projectKey: ProjectKey | null;
  onKey: (key: ProjectKey | null) => void;
  /** FL's Piano Roll play button: plays this pattern (switching to Pattern mode); again pauses. */
  onPlayPattern: () => void;
  /** This pattern is playing (in Pattern mode). */
  playingPattern: boolean;
  /** This pattern's clips in the Arrangement, so the playhead follows the song. */
  song?: SongPlacement;
  /** Moves the playhead (ruler click or drag); `final` on release. */
  onSeek: (tick: number, final: boolean) => void;
  /** While following a partner: their pointer here, kept in view. */
  follow?: { tick: number; pitch: number } | null;
  /** The time selection on the ruler changed (null: cleared). Playback loops it (FL Studio). */
  onTimeSelection?: (range: readonly [number, number] | null) => void;
}

/** Copied notes (any channel), relative to the earliest one. Shared by every pattern. */
let clipboard: { notes: Omit<Note, "ch">[]; start: number } | null = null;

/** Notes that cross `tick` (start before it, end after it) between two pitches, for Slice. */
function notesCrossing(notes: readonly { id: string; note: Note }[], tick: number, p0: number, p1: number) {
  const [lo, hi] = [Math.min(p0, p1), Math.max(p0, p1)];
  return notes
    .filter(({ note }) => note.pitch >= lo && note.pitch <= hi && note.tick < tick && note.tick + note.len > tick)
    .map((n) => n.id);
}

/** Muted / unmuted / mixed, for the undo label of a Mute gesture. */
function muteVerb(notes: readonly Note[]) {
  if (notes.every((n) => !n.mute)) return "Mute";
  if (notes.every((n) => n.mute)) return "Unmute";
  return "Toggle mute of";
}

type Gesture =
  | {
      kind: "move" | "resize";
      ids: string[];
      startTick: number;
      startPitch: number;
      moved: boolean;
      dTick: number;
      dPitch: number;
      anchorId: string;
    }
  | {
      kind: "draw";
      note: Note;
      startTick: number;
      startPitch: number;
      offset: number;
      /** Shift+drag: the drag sets the length instead of moving the note. */
      stretch: boolean;
    }
  | { kind: "erase"; ids: Set<string> }
  | { kind: "mute"; ids: Set<string> }
  | { kind: "slice"; tick: number; fromPitch: number; toPitch: number }
  | { kind: "marquee"; x0: number; y0: number; x1: number; y1: number; additive: boolean }
  | { kind: "pan"; x: number; y: number; left: number; top: number }
  | { kind: "paint"; notes: Note[]; lastCell: number }
  | { kind: "time"; start: number; end: number }
  /** A press on the ruler: a click seeks; dragging past a few pixels selects time instead. */
  | { kind: "seek"; x0: number; tick: number };

/** Fastest scroll per frame while dragging past an edge: px across, rows up or down. */
const EDGE_MAX_X = 14;
const EDGE_MAX_ROWS = 0.4;

/**
 * Everything about a note except where it goes, and except mute (a new note is never muted);
 * new notes copy it from the last note touched.
 */
type NoteTemplate = Omit<Note, "ch" | "tick" | "pitch" | "mute" | "by">;

/** What gesture handlers read from a pointer event; edge scrolling replays the last one. */
interface PointerLike {
  clientX: number;
  clientY: number;
  altKey: boolean;
}

/** The tools' grid for the Piano Roll's snap (the nearest of theirs). */
const TOOL_GRID_FOR = (snap: number) => TOOL_GRIDS.reduce((a, b) => (Math.abs(b.ticks - snap) < Math.abs(a.ticks - snap) ? b : a)).ticks;
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
/** Zoom is relative to "the loop fits the width" (100%). */
const ZOOM_MIN = 0.5;
const ZOOM_MAX = 16;
const ZOOM_STEP = 1.25;
const readRowH = () => {
  try {
    const v = Number(localStorage.getItem(ROW_H_KEY));
    return Number.isFinite(v) && v >= ROW_H_MIN && v <= ROW_H_MAX ? v : ROW_H;
  } catch {
    return ROW_H;
  }
};

export function PianoRoll(props: PianoRollProps) {
  const { pattern, channel, commands, tool, presence, onSeek } = props;
  // Only the presence this editor draws: a partner's pointer elsewhere doesn't redraw it.
  const showPartners = usePartnerHighlights();
  const peers = usePeersBy(props.peers, (p) => [
    showPartners,
    p.presence.hold,
    p.presence.drag,
    p.presence.select,
    p.presence.hover,
    p.presence.pointer?.panel === "pianoroll" ? p.presence.pointer : null,
  ]);
  /** Snap to scale (FL's magnet): drawn and moved notes land in the project's key. This screen only. */
  const [scaleSnap, setScaleSnap] = useState(false);
  const scaleSnapNow = useRef(scaleSnap);
  scaleSnapNow.current = scaleSnap;
  const keyNow = useRef(props.projectKey);
  keyNow.current = props.projectKey;
  /** The pitch a new or moved note takes at this height: in the key when the magnet is on. */
  const notePitch = (v: View, y: number) => {
    const p = clamp(pitchOfY(v, y), 0, PITCH_MAX);
    return scaleSnapNow.current ? snapToScale(p, keyNow.current) : p;
  };
  const [snapIndex, setSnapIndex] = useState(DEFAULT_SNAP);
  const [ghosts, setGhosts] = useState(true);
  /** The event lane: what it shows, and its height (remembered on this browser). */
  const [laneKind, setLaneKind] = useState<LaneKind>("vel");
  const [laneH, setLaneHRaw] = useState(readLaneH);
  const setLaneH = (h: number) => {
    const next = Math.round(clamp(h, LANE_H_MIN, LANE_H_MAX));
    setLaneHRaw(next);
    try {
      localStorage.setItem(LANE_H_KEY, String(next));
    } catch {
      /* not remembered */
    }
  };
  /** FL's Slide toggle: new notes are slide notes. */
  const [slideMode, setSlideMode] = useState(false);
  /** FL's chord stamp: a chord id, or null for single notes. */
  const [stamp, setStamp] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [toolsMenu, setToolsMenu] = useState<{ x: number; y: number } | null>(null);
  /**
   * Commits note edits. A step note moved off its step gets a new key (shared/commands/notes.ts);
   * the selection follows it.
   */
  const updateNotes = (patternId: string, changes: readonly NotePatch[], verb?: string) => {
    const moved = commands.updateNotes(patternId, changes, verb);
    if (moved.size) setSelected((sel) => new Set([...sel].map((id) => moved.get(id) ?? id)));
    return moved;
  };
  /** The note the last click drew, and when (a double-click on a ghost takes it back). */
  const justDrawn = useRef<{ id: string; at: number } | null>(null);
  const [zoom, setZoom] = useState(1);
  const [rowH, setRowH] = useState(readRowH);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [size, setSize] = useState({ width: 0, height: 0 });

  const section = useRef<HTMLElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const gridCanvas = useRef<HTMLCanvasElement>(null);
  const notesCanvas = useRef<HTMLCanvasElement>(null);
  const velCanvas = useRef<HTMLCanvasElement>(null);
  const playhead = useRef<HTMLDivElement>(null);
  const overview = useRef<HTMLDivElement>(null);
  const overviewMap = useRef<HTMLCanvasElement>(null);
  const overviewThumb = useRef<HTMLDivElement>(null);
  /** Set below; read through a ref so draw() keeps a stable identity. */
  const drawOverviewRef = useRef<(v: View, p: Palette) => void>(() => {});
  const overviewDrag = useRef<{
    part: "body" | "start" | "end";
    x: number;
    left: number;
    width: number;
    zoom: number;
    /** The tick at the end that stays put while the other end zooms. */
    fixedTick: number;
  } | null>(null);
  const gesture = useRef<Gesture | null>(null);
  const timeSelection = useRef<readonly [number, number] | null>(null);
  /** Sets the time selection and tells the studio, which loops playback over it. */
  const setTimeSel = (range: readonly [number, number] | null) => {
    timeSelection.current = range;
    props.onTimeSelection?.(range);
  };
  const velGesture = useRef<{ ids: string[]; values: Map<string, number>; draw: boolean } | null>(
    null,
  );
  const wheelVel = useRef<{
    values: Map<string, number>;
    timer: ReturnType<typeof setTimeout>;
  } | null>(null);
  /**
   * What a new note copies: every property of the last note you clicked, drew, resized or changed
   * the velocity of, except where it goes (channel, start, pitch). FL Studio's rule. New note
   * properties added to Note are picked up automatically.
   */
  const template = useRef<NoteTemplate>({ len: STEP_TICKS, vel: VEL_DEFAULT });
  const remember = (note: Partial<Note>) => {
    const next: Record<string, unknown> = { ...template.current, ...note };
    // Not copied: where it goes, mute, and who made it. The step mark is copied: after clicking a
    // step's tab, new notes are tabs too, as FL copies a step note's (zero) length (owner, 28 Nov 2026).
    // Slide and portamento aren't copied either: the Slide button makes new notes slides.
    for (const where of ["ch", "tick", "pitch", "mute", "by", "slide", "porta"]) delete next[where];
    template.current = next as NoteTemplate;
  };
  /**
   * Hear a note you place, drag or grab, but only while nothing is playing: during playback,
   * placing notes is silent, as in FL Studio (it would clash with the beat). Clicking the keys
   * on the left always plays.
   */
  const preview = (ch: ChannelIndex, pitch: number, vel?: number) => {
    if (!engine.playing) void engine.audition(ch, pitch, vel);
  };
  /** Last pointer position during a gesture, replayed while dragging near an edge scrolls. */
  const lastPointer = useRef<PointerLike | null>(null);
  const edgeFrame = useRef(0);
  /** The pointer a gesture belongs to: a second finger or pen doesn't take it over. */
  const gesturePointer = useRef<number | null>(null);
  /**
   * Ends a gesture without committing it: Escape, a cancelled pointer, a lost release (the window
   * lost focus mid-drag, or the pointer came back with no button pressed). The partner's lock is
   * released and edge scrolling stops. (Cross-check finding 12.)
   */
  const cancelGesture = () => {
    if (!gesture.current) return false;
    const wasTime = gesture.current.kind === "time";
    gesture.current = null;
    gesturePointer.current = null;
    lastPointer.current = null;
    cancelAnimationFrame(edgeFrame.current);
    presence?.release();
    draw(wasTime ? "all" : "notes");
    return true;
  };
  const cancelNow = useRef(cancelGesture);
  cancelNow.current = cancelGesture;
  useEffect(() => {
    const onBlur = () => cancelNow.current();
    window.addEventListener("blur", onBlur);
    return () => window.removeEventListener("blur", onBlur);
  }, []);
  const palette = useRef<Palette | null>(null);
  const frame = useRef(0);
  const pendingDraw = useRef<"all" | "notes" | null>(null);

  /** The chosen snap: 0 for "Line" (resolved per zoom through `live.current.snap`). */
  const snapSetting = SNAPS[snapIndex]!.ticks;
  const loopTicks = (pattern?.lengthSteps ?? 16) * STEP_TICKS;
  const byCh = useMemo(() => new Map(props.channels.map((c) => [c.ch, c])), [props.channels]);
  const def = byCh.get(channel) ?? { name: "Channel", color: 0 };
  const color = `var(--ch-${def.color})`;
  /** Palette key of a channel's colour, for the canvas. */
  const colorKey = useCallback((ch: number) => `ch-${byCh.get(ch)?.color ?? 0}`, [byCh]);

  const notes = useMemo(
    () => pattern?.notes.filter((n) => n.note.ch === channel) ?? [],
    [pattern, channel],
  );
  // Ghosts come from every other live channel in the pattern (drums included since 28 Nov 2026:
  // the owner's request); Sequencer steps draw as faint tabs.
  const ghostNotes = useMemo(
    () =>
      pattern?.notes.filter((n) => {
        const c = byCh.get(n.note.ch);
        // Every other live channel, drums included (FL's ghost notes): steps clicked in the
        // Sequencer show too (they used to be left out).
        return n.note.ch !== channel && c !== undefined && c.deleted === null;
      }) ?? [],
    [pattern, channel, byCh],
  );
  const byId = useMemo(() => new Map(notes.map((n) => [n.id, n.note])), [notes]);

  // Keep the latest values for imperative drawing and gesture handlers.
  // Notes a partner is pressing on are locked for us until they let go.
  const held = useMemo(
    () => (pattern ? heldBy(peers, pattern.id, pattern.notes) : new Map<string, Peer>()),
    [peers, pattern],
  );
  const remote = useMemo(
    () =>
      peers
        // Both sides must exist: before the project arrives, pattern is undefined, and so is a
        // partner's absent drag, so comparing ids alone would match and crash (found in testing).
        .filter((p) => showPartners && pattern && p.presence.drag && p.presence.drag.patternId === pattern.id)
        .map((p) => ({
          color: p.color as string,
          notes: p.presence.drag!.notes.map((n) => ({
            ch: p.presence.drag!.ch,
            tick: n.tick,
            len: n.len,
            pitch: n.pitch,
            vel: n.vel,
          })),
        })),
    [peers, pattern, showPartners],
  );
  const remoteSelected = useMemo(() => {
    const out = new Map<string, string>();
    for (const p of peers)
      if (showPartners && pattern && p.presence.select?.patternId === pattern.id)
        for (const id of p.presence.select.noteIds) out.set(id, p.color);
    return out;
  }, [peers, pattern, showPartners]);
  const remoteHover = useMemo(
    () =>
      peers.flatMap((p) => {
        const h = p.presence.hover;
        if (!showPartners || !pattern || !h || h.patternId !== pattern.id || h.pitch === null) return [];
        return [{ color: p.color as string, name: p.presence.user.name, tick: h.tick, len: STEP_TICKS, pitch: h.pitch }];
      }),
    [peers, pattern, showPartners],
  );
  const remoteCursors = useMemo(
    () =>
      peers.flatMap((p) => {
        const c = p.presence.pointer;
        if (!showPartners || !pattern || c?.panel !== "pianoroll" || c.patternId !== pattern.id) return [];
        return [{ color: p.color as string, name: p.presence.user.name, tick: c.x, pitch: c.y }];
      }),
    [peers, pattern, showPartners],
  );
  const live = useRef({
    notes,
    ghostNotes,
    byId,
    selected,
    ghosts,
    loopTicks,
    get snap() {
      return resolveSnap(snapSetting, view().px);
    },
    tool,
    pattern,
    channel,
    held,
    remote,
    remoteSelected,
    remoteHover,
    remoteCursors,
    projectKey: props.projectKey,
    colorKey,
    laneKind,
    slideMode,
    stamp,
  });
  live.current = {
    notes,
    ghostNotes,
    byId,
    selected,
    ghosts,
    loopTicks,
    get snap() {
      return resolveSnap(snapSetting, view().px);
    },
    tool,
    pattern,
    channel,
    held,
    remote,
    remoteSelected,
    remoteHover,
    remoteCursors,
    projectKey: props.projectKey,
    colorKey,
    laneKind,
    slideMode,
    stamp,
  };

  // Read through a ref so a redraw scheduled by an earlier render still uses the current zoom.
  const zoomNow = useRef(zoom);
  zoomNow.current = zoom;
  const rowHNow = useRef(rowH);
  rowHNow.current = rowH;
  const view = useCallback((): View => {
    const el = scroller.current;
    const width = el?.clientWidth ?? 0;
    const height = el?.clientHeight ?? 0;
    const fit = Math.max(1, width - KEYS_W - 8) / live.current.loopTicks;
    return {
      px: fit * zoomNow.current,
      scrollLeft: el?.scrollLeft ?? 0,
      scrollTop: el?.scrollTop ?? 0,
      width,
      height,
      rowH: rowHNow.current,
    };
  }, []);

  // ---------- Zoom (width only) ----------
  const zoomAnchor = useRef<{ tick: number; x: number } | null>(null);
  /** Zooms by `factor` around x (pixels from the grid's left edge); default: the middle. */
  const zoomBy = useCallback(
    (factor: number, x?: number) => {
      const v = view();
      const at = x ?? KEYS_W + (v.width - KEYS_W) / 2;
      zoomAnchor.current = { tick: tickOfX(v, at), x: at };
      setZoom((z) => clamp(z * factor, ZOOM_MIN, ZOOM_MAX));
    },
    [view],
  );
  // ---------- Row height (vertical zoom) ----------
  const rowAnchor = useRef<{ rows: number; y: number } | null>(null);
  /** Changes the row height, keeping the row under y (default: the middle) in place. */
  const rowZoomBy = useCallback(
    (factor: number, y?: number) => {
      const v = view();
      if (factor < 1 && v.rowH <= ROW_H_MIN) return;
      const at = y ?? RULER_H + (v.height - RULER_H) / 2;
      rowAnchor.current = { rows: (at - RULER_H + v.scrollTop) / v.rowH, y: at };
      setRowH((h) => {
        const next = clamp(Math.round(h * factor), ROW_H_MIN, ROW_H_MAX);
        const stepped = next === h ? clamp(h + (factor > 1 ? 1 : -1), ROW_H_MIN, ROW_H_MAX) : next;
        try {
          localStorage.setItem(ROW_H_KEY, String(stepped));
        } catch {
          /* storage unavailable: the height just isn't remembered */
        }
        return stepped;
      });
    },
    [view],
  );
  const fitPattern = () => {
    const v = view();
    const el = scroller.current;
    if (!el) return;
    zoomAnchor.current = null;
    setZoom(1);
    el.scrollLeft = 0;
    const l = live.current;
    let low = PITCH_MAX + 1;
    let high = -1;
    const visible = l.ghosts ? [...l.notes, ...l.ghostNotes] : l.notes;
    for (const { note } of visible) {
      if (note.tick >= l.loopTicks) continue;
      low = Math.min(low, note.pitch);
      high = Math.max(high, note.pitch);
    }
    const height = v.height - RULER_H;
    if (high >= low && height > 0) {
      const next = Math.max(0.01, Math.min(ROW_H_MAX, Math.floor((height / (high - low + 5)) * 100) / 100));
      const rows = PITCH_MAX - (low + high) / 2 + 0.5;
      if (next === v.rowH) el.scrollTop = Math.max(0, rows * next - height / 2);
      else {
        rowAnchor.current = { rows, y: RULER_H + height / 2 };
        setRowH(next);
      }
    }
    draw("all");
  };
  const rowZoomByRef = useRef(rowZoomBy);
  rowZoomByRef.current = rowZoomBy;
  useLayoutEffect(() => {
    const el = scroller.current;
    const anchor = rowAnchor.current;
    rowAnchor.current = null;
    if (!el || !anchor) return;
    el.scrollTop = Math.max(0, anchor.rows * rowH - (anchor.y - RULER_H));
  }, [rowH]);

  const zoomByRef = useRef(zoomBy);
  zoomByRef.current = zoomBy;
  // React's wheel listener is passive, so it can't stop Ctrl+wheel from zooming the whole page.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const onZoomWheel = (e: globalThis.WheelEvent) => {
      // Alt+wheel changes velocity (React handler below); stop it scrolling the view as well.
      if (e.altKey) {
        e.preventDefault();
        return;
      }
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      if (e.shiftKey) {
        // Ctrl+Shift+wheel: taller or shorter rows (some browsers turn Shift+wheel into deltaX).
        const d = e.deltaY || e.deltaX;
        rowZoomByRef.current(d < 0 ? 1.15 : 1 / 1.15, Math.max(RULER_H, e.clientY - rect.top));
        return;
      }
      // A mouse wheel notch is ~100; a trackpad pinch sends many small deltas.
      const factor = clamp(Math.exp(-e.deltaY * 0.002), 0.8, 1.25);
      zoomByRef.current(factor, Math.max(KEYS_W, e.clientX - rect.left));
    };
    el.addEventListener("wheel", onZoomWheel, { passive: false });
    return () => el.removeEventListener("wheel", onZoomWheel);
  }, []);

  // ---------- Drawing ----------
  const draw = useCallback(
    (asked: "all" | "notes" = "all") => {
      // One frame draws everything asked for since the last one. A notes-only request must not
      // replace a pending full one: zooming asks for both, and the grid used to be skipped.
      const what = pendingDraw.current === "all" || asked === "all" ? "all" : "notes";
      pendingDraw.current = what;
      cancelAnimationFrame(frame.current);
      frame.current = requestAnimationFrame(() => {
        pendingDraw.current = null;
        const v = view();
        if (!v.width || !v.height) return;
        palette.current ??= readPalette();
        const p = palette.current;
        const l = live.current;
        if (what === "all" && gridCanvas.current) {
          const g = gesture.current;
          const range = g?.kind === "time" ? [Math.min(g.start, g.end), Math.max(g.start, g.end)] as const : timeSelection.current;
          drawGrid(prepare(gridCanvas.current, v), v, p, l.loopTicks, l.snap, l.projectKey, range);
        }
        if (notesCanvas.current) {
          const g = gesture.current;
          const hidden = new Set<string>();
          const preview: Note[] = [];
          if (g?.kind === "move" || g?.kind === "resize") {
            if (g.moved)
              for (const id of g.ids) {
                const n = l.byId.get(id);
                if (!n) continue;
                hidden.add(id);
                preview.push(applyGesture(n, g, l.loopTicks));
              }
          } else if (g?.kind === "erase") g.ids.forEach((id) => hidden.add(id));
          else if (g?.kind === "mute")
            g.ids.forEach((id) => {
              const n = l.byId.get(id);
              if (!n) return;
              hidden.add(id);
              preview.push(n.mute ? { ...n, mute: undefined } : { ...n, mute: true });
            });
          else if (g?.kind === "draw") preview.push(g.note);
          else if (g?.kind === "paint") preview.push(...g.notes);
          drawNotes(prepare(notesCanvas.current, v), v, p, {
            notes: l.notes,
            ghosts: l.ghosts ? l.ghostNotes : [],
            selected: l.selected,
            hidden,
            preview,
            marquee: g?.kind === "marquee" ? g : null,
            knife: g?.kind === "slice" ? g : null,
            color: p[l.colorKey(l.channel)]!,
            colorKey: l.colorKey,
            loopTicks: l.loopTicks,
            held: new Map([...l.held].map(([id, peer]) => [id, peer.color])),
            remote: l.remote,
            remoteSelected: l.remoteSelected,
            remoteHover: l.remoteHover,
            cursors: l.remoteCursors,
          });
        }
        if (velCanvas.current) drawVelocity(velCanvas.current, v, p);
        drawOverviewRef.current(v, p);
      });
    },
    [view],
  );

  /** Geometry of the overview bar: track width and the thumb's position and width, in px. */
  const overviewBox = (v: View) => {
    const track = overview.current?.clientWidth ?? 0;
    const content = live.current.loopTicks * v.px + 8;
    const visible = Math.max(1, v.width - KEYS_W);
    const width = Math.max(16, Math.min(1, visible / content) * track);
    const left = Math.min(track - width, (v.scrollLeft / content) * track);
    return { track, content, width, left: Math.max(0, left) };
  };

  const drawOverview = (v: View, p: Palette) => {
    const thumb = overviewThumb.current;
    const canvas = overviewMap.current;
    if (!thumb || !canvas) return;
    const box = overviewBox(v);
    thumb.style.transform = `translateX(${box.left}px)`;
    thumb.style.width = `${box.width}px`;
    // Mini map of this channel's notes across the whole pattern.
    const h = canvas.clientHeight;
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(box.track * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(box.track * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, box.track, h);
    const l = live.current;
    const shown = l.notes.filter((n) => n.note.tick < l.loopTicks);
    if (!shown.length) return;
    const pitches = shown.map((n) => n.note.pitch);
    const lo = Math.min(...pitches);
    const span = Math.max(12, Math.max(...pitches) - lo);
    ctx.fillStyle = p[l.colorKey(l.channel)]!;
    for (const { note } of shown) {
      const x = (note.tick / l.loopTicks) * box.track;
      const w = Math.max(1, (note.len / l.loopTicks) * box.track);
      const y = (1 - (note.pitch - lo) / span) * (h - 4) + 1;
      ctx.fillRect(x, y, w, 2);
    }
  };

  drawOverviewRef.current = drawOverview;

  const onOverviewDown = (e: PointerEvent<HTMLDivElement>) => {
    const el = scroller.current;
    if (!el || e.button !== 0) return;
    e.preventDefault();
    const v = view();
    const box = overviewBox(v);
    const x = e.clientX - e.currentTarget.getBoundingClientRect().left;
    const handle = 6;
    let part: "body" | "start" | "end" = "body";
    if (Math.abs(x - box.left) <= handle) part = "start";
    else if (Math.abs(x - (box.left + box.width)) <= handle) part = "end";
    else if (x < box.left || x > box.left + box.width) {
      // Clicked the track: centre the view there, then drag from it.
      el.scrollLeft = (x / box.track) * box.content - (v.width - KEYS_W) / 2;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    const now = view();
    overviewDrag.current = {
      part,
      x: e.clientX,
      left: el.scrollLeft,
      width: overviewBox(now).width,
      zoom,
      fixedTick: part === "start" ? tickOfX(now, now.width) : tickOfX(now, KEYS_W),
    };
  };

  const onOverviewMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = overviewDrag.current;
    const el = scroller.current;
    if (!d || !el) return;
    const v = view();
    const box = overviewBox(v);
    const dx = e.clientX - d.x;
    if (d.part === "body") {
      el.scrollLeft = d.left + dx * (box.content / box.track);
      return;
    }
    // Dragging an end: a narrower thumb shows less of the pattern, so zoom in, and the other end
    // stays where it was.
    const width = Math.max(16, d.width + (d.part === "end" ? dx : -dx));
    zoomAnchor.current = d.part === "start" ? { tick: d.fixedTick, x: v.width } : { tick: d.fixedTick, x: KEYS_W };
    setZoom(clamp((d.zoom * d.width) / width, ZOOM_MIN, ZOOM_MAX));
  };

  const drawVelocity = (canvas: HTMLCanvasElement, v: View, p: Palette) => {
    const H = canvas.clientHeight || 72;
    const lane: View = { ...v, height: H };
    const ctx = prepare(canvas, lane);
    const l = live.current;
    const kind = l.laneKind;
    ctx.fillStyle = p.n1!;
    ctx.fillRect(0, 0, lane.width, H);
    ctx.fillStyle = p.n6!;
    ctx.fillRect(0, 0, lane.width, 1);
    ctx.fillRect(KEYS_W - 1, 0, 1, H);
    // Pan and fine pitch go both ways: a line at the centre.
    const mid = kind === "vel" ? H - 4 : Math.round(laneY(0, kind, H)) + 0.5;
    if (kind !== "vel") ctx.fillRect(KEYS_W, mid - 0.5, lane.width - KEYS_W, 1);
    const override = velGesture.current?.values ?? (kind === "vel" ? wheelVel.current?.values : undefined);
    ctx.save();
    ctx.beginPath();
    ctx.rect(KEYS_W, 0, lane.width - KEYS_W, H);
    ctx.clip();
    for (const { id, note } of l.notes) {
      if (note.tick >= l.loopTicks) continue;
      const value = override?.get(id) ?? laneValue(note, kind);
      const x = Math.round(xOfTick(v, note.tick)) + 0.5;
      const top = laneY(value, kind, H);
      const sel = l.selected.has(id);
      ctx.fillStyle = sel ? p.n12! : p[l.colorKey(l.channel)]!;
      ctx.fillRect(x - 0.5, Math.min(top, mid), 1, Math.abs(mid - top));
      ctx.fillRect(x - 2.5, top - 2, 5, 5);
    }
    ctx.restore();
  };

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const observer = new ResizeObserver(() =>
      setSize({ width: el.clientWidth, height: el.clientHeight }),
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Keep the tick that was under the mouse (or the middle of the grid) in place after a zoom.
  // The spacer has its new width by now, so the new scroll position isn't clamped to the old one.
  useLayoutEffect(() => {
    const el = scroller.current;
    const anchor = zoomAnchor.current;
    zoomAnchor.current = null;
    if (!el || !anchor) return;
    el.scrollLeft = Math.max(0, anchor.tick * view().px - (anchor.x - KEYS_W));
  }, [zoom, view]);

  const lastLayout = useRef(props.layoutRevision);
  useLayoutEffect(() => {
    if (lastLayout.current === props.layoutRevision) return;
    lastLayout.current = props.layoutRevision;
    const el = scroller.current;
    if (!el) return;
    const v = view();
    const centre = RULER_H + (v.height - RULER_H) / 2;
    rowAnchor.current = v.rowH === ROW_H ? null : { rows: (v.scrollTop + centre - RULER_H) / v.rowH, y: centre };
    zoomAnchor.current = null;
    el.scrollLeft = 0;
    setZoom(1);
    setRowH(ROW_H);
    draw("all");
  }, [props.layoutRevision, draw, view]);

  // Colours come from the theme: read them again when it changes.
  const theme = useTheme();
  useLayoutEffect(() => {
    palette.current = null;
  }, [theme]);
  const display = useDisplayVersion();
  // Following a partner: their pointer stays in view (scrolls when it leaves the visible part).
  const followTick = props.follow?.tick;
  const followPitch = props.follow?.pitch;
  useEffect(() => {
    const el = scroller.current;
    if (!el || followTick === undefined || followPitch === undefined) return;
    const v = view();
    const x = followTick * v.px - el.scrollLeft;
    const visibleW = el.clientWidth - KEYS_W;
    if (x < 0 || x > visibleW - 24) el.scrollLeft = Math.max(0, followTick * v.px - visibleW / 2);
    const y = (PITCH_MAX - followPitch) * v.rowH - el.scrollTop;
    const visibleH = el.clientHeight - RULER_H;
    if (y < 0 || y > visibleH - v.rowH) el.scrollTop = Math.max(0, (PITCH_MAX - followPitch) * v.rowH - visibleH / 2);
  }, [followTick, followPitch, view]);
  useLayoutEffect(() => draw("all"), [draw, size, loopTicks, zoom, snapSetting, rowH, props.projectKey, theme, display]);
  useLayoutEffect(
    () => draw("notes"),
    [draw, notes, ghostNotes, selected, ghosts, channel, held, remote, remoteSelected, remoteHover, remoteCursors, colorKey],
  );

  // Partners see your selection outlined in your colour.
  useEffect(() => {
    if (pattern) presence?.setSelection(pattern.id, [...selected]);
  }, [presence, pattern, selected]);

  // Scroll to this channel's notes (or its usual register) when the channel changes.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const pitches = live.current.notes.map((n) => n.note.pitch).sort((a, b) => a - b);
    const focus = pitches.length ? pitches[Math.floor(pitches.length / 2)]! : 60;
    el.scrollTop = clamp((PITCH_MAX - focus) * rowHNow.current - el.clientHeight / 2 + RULER_H, 0, contentHeight(rowHNow.current));
    setTimeSel(null);
    setSelected(new Set());
    draw("all");
    // Only on channel or pattern change, not on every note edit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channel, pattern?.id]);

  // Drop selected ids that no longer exist (deleted by undo, or by a partner from M1).
  useEffect(() => {
    if ([...selected].some((id) => !byId.has(id)))
      setSelected(new Set([...selected].filter((id) => byId.has(id))));
  }, [byId, selected]);

  usePlayheadFrame(pattern?.id ?? null, (tick) => {
    const el = playhead.current;
    if (!el) return;
    if (tick === null) {
      el.style.display = "none";
      return;
    }
    const x = xOfTick(view(), tick);
    el.style.display = x < KEYS_W ? "none" : "block";
    el.style.transform = `translateX(${x}px)`;
  }, props.song);

  // ---------- Hit testing ----------
  const pointerPos = (e: { clientX: number; clientY: number }) => {
    const rect = scroller.current!.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  const noteAt = (x: number, y: number): { id: string; note: Note; edge: boolean } | null => {
    const v = view();
    const l = live.current;
    for (let i = l.notes.length - 1; i >= 0; i--) {
      const { id, note } = l.notes[i]!;
      if (note.tick >= l.loopTicks) continue;
      const r = noteRect(v, note);
      // A step note's tab is thin: it can be grabbed a little either side of where it is drawn,
      // and its right half resizes it (FL: drag a step's end to give it a length), its left half moves it.
      const pad = note.step ? 2 : 0;
      if (x >= r.x - pad && x <= r.x + r.w + pad && y >= r.y && y < r.y + r.h) {
        const edge = note.step ? x >= r.x + r.w / 2 : x >= r.x + r.w - Math.min(RESIZE_PX, r.w / 3);
        return { id, note, edge };
      }
    }
    return null;
  };

  /** The ghost note (another channel's) under the pointer, if any. */
  const ghostAt = (x: number, y: number): Note | null => {
    const v = view();
    const l = live.current;
    for (let i = l.ghostNotes.length - 1; i >= 0; i--) {
      const { note } = l.ghostNotes[i]!;
      if (note.tick >= l.loopTicks) continue;
      const r = noteRect(v, note);
      if (x >= r.x && x <= r.x + r.w && y >= r.y && y < r.y + r.h) return note;
    }
    return null;
  };

  const setHover = (x: number, y: number, alt: boolean) => {
    const el = scroller.current;
    if (!el) return;
    const v = view();
    const l0 = live.current;
    if (x < KEYS_W) {
      const pitch = pitchOfY(v, y);
      el.dataset.hint = `${def.name} · ${pitchName(clamp(pitch, 0, PITCH_MAX))}`;
      el.dataset.hintKeys = "click a key to hear it";
      el.style.cursor = "default";
      presence?.setHover(null);
      return;
    }
    if (y < RULER_H) {
      el.dataset.hint = `Playhead · ${positionLabel(clamp(Math.floor(tickOfX(v, x)), 0, l0.loopTicks - 1))}`;
      el.dataset.hintKeys = "click or drag to move the playhead · Ctrl+drag selects time · Ctrl+←/→ shifts the selection";
      el.style.cursor = "col-resize";
      presence?.setHover(null);
      return;
    }
    if (l0.pattern)
      presence?.setHover({
        patternId: l0.pattern.id,
        ch: l0.channel,
        tick: clamp(snapDown(tickOfX(v, x), STEP_TICKS), 0, l0.loopTicks - 1),
        pitch: clamp(pitchOfY(v, y), 0, PITCH_MAX),
      });
    const hit = y > RULER_H ? noteAt(x, y) : null;
    const tick = clamp(
      alt ? Math.floor(tickOfX(v, x)) : snapDown(tickOfX(v, x), live.current.snap),
      0,
      live.current.loopTicks - 1,
    );
    const holder = hit ? live.current.held.get(hit.id) : undefined;
    if (hit && holder) {
      el.dataset.hint = `${holder.presence.user.name} is editing this note`;
      el.dataset.hintKeys = "it unlocks when they let go";
      el.style.cursor = "not-allowed";
    } else if (hit) {
      const t = live.current.tool;
      el.dataset.hint = `${def.name} · ${pitchName(hit.note.pitch)} · vel ${hit.note.vel} · ${positionLabel(hit.note.tick)}${hit.note.mute ? " · muted" : ""}`;
      el.dataset.hintKeys =
        t === "delete"
          ? "click or drag to delete"
          : t === "mute"
            ? "click or drag to mute or unmute"
            : t === "slice"
              ? "click to cut here · drag up or down to cut several · Alt: no snap"
              : hit.edge
                ? "drag to resize · Alt: no snap"
                : "drag to move · right-click to delete · Alt+wheel: velocity";
      // FL: delete, mute and slice show their tool over a note too; otherwise move or resize arrows.
      el.style.cursor = t === "slice" || t === "delete" || t === "mute" ? toolCursor(t) : hit.edge ? "ew-resize" : "move";
    } else {
      el.dataset.hint = `${def.name} · ${pitchName(clamp(pitchOfY(v, y), 0, PITCH_MAX))} · ${positionLabel(tick)}`;
      const t = live.current.tool;
      el.dataset.hintKeys =
        t === "draw"
          ? "click to add · Shift+drag sets length · right-drag to delete · Ctrl+drag to select · Alt: no snap"
          : t === "paint"
            ? "drag to paint one note per snap · right-drag to delete · Alt: no snap"
            : t === "delete"
              ? "drag over notes to delete them"
              : t === "mute"
                ? "drag over notes to mute or unmute them"
                : t === "slice"
                  ? "drag up or down across notes to cut them here · Alt: no snap"
                  : "drag to select · double-click to add · right-drag to delete";
      el.style.cursor = toolCursor(t);
    }
  };

  /**
   * Length for a new note: FL Studio's rule, the length of the last note you resized or clicked,
   * whatever the snap. (Paint caps it to one snap cell so a roll's notes don't overlap.)
   */
  const newLen = () => template.current.len;

  /** While a gesture is past an edge of the grid, scroll and replay the last pointer move (see edgeScroll.ts). */
  const edgeScroll = () => {
    cancelAnimationFrame(edgeFrame.current);
    const step = () => {
      const g = gesture.current;
      const el = scroller.current;
      const p = lastPointer.current;
      if (!g || !el || !p || g.kind === "pan") return;
      const rect = el.getBoundingClientRect();
      const dx = edgeSpeed(p.clientX - rect.left - KEYS_W, el.clientWidth - KEYS_W, EDGE_MAX_X);
      const dy =
        g.kind === "seek" || g.kind === "resize"
          ? 0
          : edgeSpeed(p.clientY - rect.top - RULER_H, el.clientHeight - RULER_H, EDGE_MAX_ROWS * rowHNow.current);
      if (dx || dy) {
        const left = el.scrollLeft;
        const top = el.scrollTop;
        el.scrollLeft += dx;
        el.scrollTop += dy;
        if (el.scrollLeft !== left || el.scrollTop !== top) onPointerMove(p);
      }
      edgeFrame.current = requestAnimationFrame(step);
    };
    edgeFrame.current = requestAnimationFrame(step);
  };

  // ---------- Pointer gestures ----------
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    const l = live.current;
    if (!l.pattern) return;
    const { x, y } = pointerPos(e);
    if (x > e.currentTarget.clientWidth || y > e.currentTarget.clientHeight) return; // scrollbars
    section.current?.focus({ preventScroll: true });
    const v = view();
    if (e.button === 1) {
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      gesture.current = {
        kind: "pan",
        x: e.clientX,
        y: e.clientY,
        left: v.scrollLeft,
        top: v.scrollTop,
      };
      return;
    }
    if (x < KEYS_W) {
      if (e.button === 0) void engine.audition(l.channel, clamp(pitchOfY(v, y), 0, PITCH_MAX));
      return;
    }
    if (y < RULER_H) {
      if (e.button !== 0) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      const tick = rulerTick(x, e.altKey);
      // FL: drag along the ruler to select the bars to loop (Ctrl+drag too); a click moves the playhead.
      const selectTime = e.ctrlKey || e.metaKey;
      gesture.current = selectTime ? { kind: "time", start: tick, end: tick } : { kind: "seek", x0: x, tick };
      lastPointer.current = { clientX: e.clientX, clientY: e.clientY, altKey: e.altKey };
      if (selectTime) draw("all");
      else onSeek(clamp(Math.floor(tickOfX(v, x)), 0, l.loopTicks - 1), false);
      edgeScroll();
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    lastPointer.current = { clientX: e.clientX, clientY: e.clientY, altKey: e.altKey };
    edgeScroll();
    const hit = noteAt(x, y);
    if (hit && l.held.has(hit.id)) return; // a partner is editing it
    if (e.button === 2 || (e.button === 0 && l.tool === "delete")) {
      gesture.current = { kind: "erase", ids: new Set(hit ? [hit.id] : []) };
      draw("notes");
      return;
    }
    if (e.button !== 0) return;
    const tickRaw = tickOfX(v, x);
    const pitch = notePitch(v, y);
    if (l.tool === "mute") {
      gesture.current = { kind: "mute", ids: new Set(hit ? [hit.id] : []) };
      draw("notes");
      return;
    }
    if (l.tool === "slice") {
      const at = e.altKey ? Math.round(tickRaw) : snapRound(tickRaw, l.snap);
      gesture.current = { kind: "slice", tick: clamp(at, 0, l.loopTicks), fromPitch: pitch, toPitch: pitch };
      draw("notes");
      return;
    }
    if (hit) {
      let ids: string[];
      if (e.shiftKey) {
        const next = new Set(l.selected);
        if (next.has(hit.id)) next.delete(hit.id);
        else next.add(hit.id);
        setSelected(next);
        ids = [...next];
      } else if (l.selected.has(hit.id)) ids = [...l.selected].filter((id) => !l.held.has(id));
      else {
        setSelected(new Set([hit.id]));
        ids = [hit.id];
      }
      gesture.current = {
        kind: hit.edge ? "resize" : "move",
        ids,
        startTick: tickRaw,
        startPitch: pitch,
        moved: false,
        dTick: 0,
        dPitch: 0,
        anchorId: hit.id,
      };
      if (!hit.edge) preview(l.channel, hit.note.pitch, hit.note.vel);
      presence?.setHold(l.pattern.id, l.channel, ids);
      return;
    }
    if (l.tool === "paint" && !e.ctrlKey && !e.metaKey) {
      const cellTicks = e.altKey || l.snap <= 1 ? STEP_TICKS : l.snap;
      const cell = Math.floor(tickRaw / cellTicks);
      gesture.current = { kind: "paint", notes: [], lastCell: -1 };
      paintTo(gesture.current, cell, cellTicks, pitch);
      preview(l.channel, pitch);
      draw("notes");
      return;
    }
    if (l.tool === "select" || e.ctrlKey || e.metaKey) {
      if (!e.shiftKey) setSelected(new Set());
      gesture.current = { kind: "marquee", x0: x, y0: y, x1: x, y1: y, additive: e.shiftKey };
      return;
    }
    const start = clamp(
      e.altKey ? Math.floor(tickRaw) : snapDown(tickRaw, l.snap),
      0,
      l.loopTicks - 1,
    );
    const stretch = e.shiftKey && l.tool === "draw";
    const len = stretch ? Math.max(1, Math.min(l.snap, l.loopTicks - start)) : Math.min(newLen(), l.loopTicks - start);
    gesture.current = {
      kind: "draw",
      // Shift+drag sets a length: an ordinary note, even after clicking a step's tab.
      note: { ...template.current, ...newMarks(), ...(stretch ? { step: undefined } : {}), ch: l.channel, tick: start, len, pitch },
      startTick: tickRaw,
      startPitch: pitch,
      offset: tickRaw - start,
      stretch,
    };
    preview(l.channel, pitch);
    draw("notes");
  };

  /** Adds a note at every cell from the last painted one to `cell` (fast drags skip cells). */
  const paintTo = (g: Extract<Gesture, { kind: "paint" }>, cell: number, cellTicks: number, pitch: number) => {
    const l = live.current;
    const from = g.lastCell < 0 ? cell : Math.min(g.lastCell, cell);
    const to = g.lastCell < 0 ? cell : Math.max(g.lastCell, cell);
    g.lastCell = cell;
    const len = Math.min(newLen(), cellTicks);
    for (let c = from; c <= to; c++) {
      const tick = c * cellTicks;
      if (tick < 0 || tick >= l.loopTicks) continue;
      const taken =
        g.notes.some((n) => n.tick === tick) ||
        l.notes.some(({ note }) => note.tick === tick && note.pitch === pitch);
      if (!taken) g.notes.push({ ...template.current, ...newMarks(), ch: l.channel, tick, len: Math.min(len, l.loopTicks - tick), pitch });
    }
  };

  /** Partners see your pointer on the same tick and pitch, whatever their zoom. */
  const sendPointer = (x: number, y: number) => {
    const l = live.current;
    if (!presence) return;
    if (!l.pattern || x < KEYS_W || y < RULER_H) return presence.setPointer(null);
    const v = view();
    presence.setPointer({
      panel: "pianoroll",
      x: tickOfX(v, x),
      y: PITCH_MAX + 1 - (y - RULER_H + v.scrollTop) / v.rowH,
      patternId: l.pattern.id,
      ch: null,
    });
  };

  const onPointerMove = (e: PointerLike) => {
    const { x, y } = pointerPos(e);
    sendPointer(x, y);
    const g = gesture.current;
    if (!g) {
      setHover(x, y, e.altKey);
      return;
    }
    lastPointer.current = { clientX: e.clientX, clientY: e.clientY, altKey: e.altKey };
    const v = view();
    const l = live.current;
    if (g.kind === "time") {
      g.end = rulerTick(x, e.altKey);
      draw("all");
      return;
    }
    if (g.kind === "seek") {
      if (Math.abs(x - g.x0) > 4) {
        gesture.current = { kind: "time", start: g.tick, end: rulerTick(x, e.altKey) };
        draw("all");
        return;
      }
      onSeek(clamp(Math.floor(tickOfX(v, x)), 0, l.loopTicks - 1), false);
      return;
    }
    if (g.kind === "paint") {
      const cellTicks = e.altKey || l.snap <= 1 ? STEP_TICKS : l.snap;
      const pitch = notePitch(v, y);
      paintTo(g, Math.floor(tickOfX(v, x) / cellTicks), cellTicks, pitch);
      if (l.pattern) presence?.setDrag(l.pattern.id, l.channel, g.notes.slice(-128).map((n, i) => ({ id: `paint${i}`, ...n })));
      draw("notes");
      return;
    }
    if (g.kind === "pan") {
      scroller.current!.scrollLeft = g.left - (e.clientX - g.x);
      scroller.current!.scrollTop = g.top - (e.clientY - g.y);
      return;
    }
    if (g.kind === "erase" || g.kind === "mute") {
      const hit = noteAt(x, y);
      if (hit && !g.ids.has(hit.id) && !l.held.has(hit.id)) {
        g.ids.add(hit.id);
        draw("notes");
      }
      return;
    }
    if (g.kind === "slice") {
      const to = clamp(pitchOfY(v, y), 0, PITCH_MAX);
      if (to !== g.toPitch) {
        g.toPitch = to;
        draw("notes");
      }
      return;
    }
    if (g.kind === "marquee") {
      g.x1 = clamp(x, KEYS_W, v.width);
      g.y1 = clamp(y, RULER_H, v.height);
      draw("notes");
      return;
    }
    const tickRaw = tickOfX(v, x);
    const pitch = notePitch(v, y);
    const step = e.altKey ? 1 : l.snap;
    if (g.kind === "draw" && g.stretch) {
      // Shift+drag: the note stays put and its end follows the pointer (at least one snap).
      const end = Math.max(g.note.tick + step, snapRound(tickRaw, step));
      const len = clamp(end - g.note.tick, 1, l.loopTicks - g.note.tick);
      if (len !== g.note.len) {
        g.note = { ...g.note, len };
        if (l.pattern) presence?.setDrag(l.pattern.id, l.channel, [{ id: "draft", ...g.note }]);
        draw("notes");
      }
      return;
    }
    if (g.kind === "draw") {
      const start = clamp(snapRound(tickRaw - g.offset, step), 0, l.loopTicks - 1);
      const moved = {
        ...g.note,
        tick: start,
        pitch,
        len: Math.min(g.note.len, l.loopTicks - start),
      };
      if (moved.pitch !== g.note.pitch) preview(l.channel, moved.pitch);
      g.note = moved;
      if (l.pattern) presence?.setDrag(l.pattern.id, l.channel, [{ id: "draft", ...moved }]);
      draw("notes");
      return;
    }
    // The anchor note's start (moving) or end (resizing) lands on the grid, as in FL.
    const anchorNote = l.byId.get(g.anchorId);
    let dTick = anchorNote
      ? snapEdgeDelta(g.kind === "move" ? anchorNote.tick : anchorNote.tick + anchorNote.len, tickRaw - g.startTick, step)
      : snapRound(tickRaw - g.startTick, step);
    let dPitch = g.kind === "move" ? pitch - g.startPitch : 0;
    if (g.kind === "move") {
      // The whole selection stops at an edge together (no notes piling up there).
      const moving = g.ids.flatMap((id) => {
        const n = l.byId.get(id);
        return n ? [n] : [];
      });
      dTick = groupLimit(dTick, moving.map((n) => n.tick), 0, l.loopTicks - 1);
      dPitch = groupLimit(dPitch, moving.map((n) => n.pitch), 0, PITCH_MAX);
    }
    if (dTick === g.dTick && dPitch === g.dPitch && g.moved) return;
    if (!g.moved && dTick === 0 && dPitch === 0) return;
    if (g.kind === "move" && dPitch !== g.dPitch) {
      const anchor = l.byId.get(g.anchorId);
      if (anchor)
        preview(l.channel, clamp(anchor.pitch + dPitch, 0, PITCH_MAX), anchor.vel);
    }
    g.moved = true;
    g.dTick = dTick;
    g.dPitch = dPitch;
    if (l.pattern)
      presence?.setDrag(
        l.pattern.id,
        l.channel,
        g.ids.flatMap((id) => {
          const n = l.byId.get(id);
          return n ? [{ id, ...applyGesture(n, g, l.loopTicks) }] : [];
        }),
      );
    draw("notes");
  };

  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    const g = gesture.current;
    gesture.current = null;
    lastPointer.current = null;
    cancelAnimationFrame(edgeFrame.current);
    presence?.release();
    const l = live.current;
    if (!g || !l.pattern) return;
    const patternId = l.pattern.id;
    if (g.kind === "seek") {
      const tick = clamp(Math.floor(tickOfX(view(), pointerPos(e).x)), 0, l.loopTicks - 1);
      onSeek(tick, true);
      // A click outside the loop clears it (inside, it only moves the playhead).
      const range = timeSelection.current;
      if (range && (tick < range[0] || tick >= range[1])) {
        setTimeSel(null);
        draw("all");
      }
    } else if (g.kind === "time") {
      selectTimeRange(g.start, rulerTick(pointerPos(e).x, e.altKey));
    } else if (g.kind === "paint") {
      const ids = commands.addNotes(patternId, g.notes, "Paint");
      if (ids.length) setSelected(new Set());
    } else if (g.kind === "erase") {
      if (g.ids.size) commands.deleteNotes(patternId, [...g.ids]);
      setSelected((s) => new Set([...s].filter((id) => !g.ids.has(id))));
    } else if (g.kind === "mute") {
      const touched = [...g.ids].flatMap((id) => {
        const n = l.byId.get(id);
        return n ? [{ id, n }] : [];
      });
      if (touched.length)
        updateNotes(
          patternId,
          touched.map(({ id, n }) => ({ id, patch: { mute: !n.mute } })),
          muteVerb(touched.map((t) => t.n)),
        );
    } else if (g.kind === "slice") {
      const ids = notesCrossing(l.notes, g.tick, g.fromPitch, g.toPitch);
      if (ids.length) commands.sliceNotes(patternId, ids, g.tick, (id) => l.held.has(id));
    } else if (g.kind === "draw") {
      remember(g.note);
      // The chord stamp places the whole chord on the note you drew (FL's Stamp).
      if (l.stamp) {
        const made = commands.addNotes(patternId, chordPitches(g.note.pitch, l.stamp).map((pitch) => ({ ...g.note, pitch })), "Stamp");
        if (made.length) setSelected(new Set(made));
      } else {
        const id = commands.addNote(patternId, g.note);
        if (id) setSelected(new Set([id]));
        justDrawn.current = id ? { id, at: performance.now() } : null;
      }
    } else if (g.kind === "marquee") {
      const v = view();
      const [x0, x1] = [Math.min(g.x0, g.x1), Math.max(g.x0, g.x1)];
      const [y0, y1] = [Math.min(g.y0, g.y1), Math.max(g.y0, g.y1)];
      const inside = l.notes
        .filter(({ note }) => {
          const r = noteRect(v, note);
          return (
            note.tick < l.loopTicks && r.x < x1 && r.x + r.w > x0 && r.y < y1 && r.y + r.h > y0
          );
        })
        .map((n) => n.id);
      setSelected((s) => new Set(g.additive ? [...s, ...inside] : inside));
    } else if ((g.kind === "move" || g.kind === "resize") && g.moved) {
      const changes: NotePatch[] = [];
      for (const id of g.ids) {
        const n = l.byId.get(id);
        if (!n) continue;
        const next = applyGesture(n, g, l.loopTicks);
        changes.push({ id, patch: { tick: next.tick, pitch: next.pitch, len: next.len } });
        // A resized step note has a length of its own now: new notes copy that, not the tab.
        if (id === g.anchorId) remember(g.kind === "resize" ? { ...next, step: undefined } : next);
      }
      updateNotes(patternId, changes, g.kind === "move" ? "Move" : "Resize");
    } else if (g.kind === "move" || g.kind === "resize") {
      const n = l.byId.get(g.anchorId);
      if (n) remember(n);
    }
    // After the edit has re-rendered, so the hint describes the note as it is now (e.g. "muted").
    const { x, y } = pointerPos(e);
    const alt = e.altKey;
    requestAnimationFrame(() => setHover(x, y, alt));
    draw("notes");
  };

  const onDoubleClick = (e: MouseEvent<HTMLDivElement>) => {
    const l = live.current;
    if (!l.pattern) return;
    const { x, y } = pointerPos(e);
    if (x < KEYS_W || y < RULER_H) return;
    // FL: double-click a note for its properties (all selected notes, when it is one of them).
    const hit = noteAt(x, y);
    // The first click of this double-click drew a note over a ghost (Draw tool): take it back and
    // switch to the ghost's channel instead.
    const drawn = justDrawn.current;
    const ghostUnder = l.ghosts ? ghostAt(x, y) : null;
    if (hit && ghostUnder && drawn?.id === hit.id && performance.now() - drawn.at < 800) {
      commands.deleteNotes(l.pattern.id, [hit.id], undefined, "Take back");
      justDrawn.current = null;
      props.onChannel(ghostUnder.ch);
      return;
    }
    // The note this double-click's first click drew (Draw tool): drawing, not editing.
    if (hit && drawn?.id === hit.id && performance.now() - drawn.at < 800) return;
    if (hit) {
      const ids = l.selected.has(hit.id) ? [...l.selected].filter((id) => l.byId.has(id) && !l.held.has(id)) : [hit.id];
      if (!l.held.has(hit.id)) setDialog({ kind: "props", id: hit.id, ids });
      return;
    }
    // A ghost note: switch to its channel (FL).
    const ghost = l.ghosts ? ghostAt(x, y) : null;
    if (ghost) {
      props.onChannel(ghost.ch);
      return;
    }
    if (l.tool !== "select") return;
    const v = view();
    const tick = clamp(snapDown(tickOfX(v, x), l.snap), 0, l.loopTicks - 1);
    const id = commands.addNote(l.pattern.id, {
      ...template.current,
      ...newMarks(),
      ch: l.channel,
      tick,
      len: Math.min(newLen(), l.loopTicks - tick),
      pitch: notePitch(v, y),
    });
    if (id) setSelected(new Set([id]));
  };

  const onWheel = (e: WheelEvent<HTMLDivElement>) => {
    const l = live.current;
    if (e.ctrlKey || e.metaKey) return; // zoom: the native listener below
    if (!e.altKey || !l.pattern) return;
    e.preventDefault();
    const { x, y } = pointerPos(e);
    const hit = noteAt(x, y);
    const ids = hit && !l.selected.has(hit.id) ? [hit.id] : [...l.selected];
    if (!ids.length) return;
    const state = wheelVel.current ?? {
      values: new Map<string, number>(),
      timer: setTimeout(() => undefined, 0),
    };
    clearTimeout(state.timer);
    const delta = e.deltaY < 0 ? 4 : -4;
    for (const id of ids) {
      const base = state.values.get(id) ?? l.byId.get(id)?.vel ?? VEL_DEFAULT;
      state.values.set(id, clamp(base + delta, 1, 127));
    }
    const patternId = l.pattern.id;
    state.timer = setTimeout(() => {
      const values = wheelVel.current?.values;
      wheelVel.current = null;
      if (values?.size) remember({ vel: [...values.values()].at(-1)! });
      if (values?.size)
        updateNotes(
          patternId,
          [...values].map(([id, vel]) => ({ id, patch: { vel } })),
          "Change velocity of",
        );
    }, 400);
    wheelVel.current = state;
    draw("notes");
  };

  // ---------- Velocity lane ----------
  const velPos = (e: { clientX: number; clientY: number }) => {
    const rect = velCanvas.current!.getBoundingClientRect();
    const x = e.clientX - rect.left;
    // Pan and fine pitch snap to the centre within a few pixels, so they're easy to reset.
    const kind = live.current.laneKind;
    const raw = laneValueAt(e.clientY - rect.top, kind, rect.height);
    const centre = laneY(0, kind, rect.height);
    const vel = kind !== "vel" && Math.abs(e.clientY - rect.top - centre) < 3 ? 0 : raw;
    return { x, vel };
  };
  const stemAt = (x: number) => {
    const v = view();
    const l = live.current;
    let best: { id: string; d: number } | null = null;
    for (const { id, note } of l.notes) {
      if (note.tick >= l.loopTicks) continue;
      const d = Math.abs(xOfTick(v, note.tick) - x);
      if (d <= 5 && (!best || d < best.d)) best = { id, d };
    }
    return best?.id ?? null;
  };
  const onVelDown = (e: PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0 || !live.current.pattern) return;
    const { x, vel } = velPos(e);
    const id = stemAt(x);
    if (!id && !e.shiftKey) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const l = live.current;
    const ids = id && l.selected.has(id) ? [...l.selected] : id ? [id] : [];
    const values = new Map(ids.map((i) => [i, vel]));
    const free = ids.filter((i) => !l.held.has(i));
    if (!free.length && !e.shiftKey) return;
    velGesture.current = {
      ids: free,
      values: new Map(free.map((i) => [i, values.get(i) ?? vel])),
      draw: e.shiftKey,
    };
    if (l.pattern && free.length) presence?.setHold(l.pattern.id, l.channel, free);
    draw("notes");
  };
  const onVelMove = (e: PointerEvent<HTMLCanvasElement>) => {
    const g = velGesture.current;
    if (!g) return;
    const { x, vel } = velPos(e);
    if (g.draw) {
      const id = stemAt(x);
      if (id) g.values.set(id, vel);
    } else g.ids.forEach((id) => g.values.set(id, vel));
    draw("notes");
  };
  const onVelUp = () => {
    const g = velGesture.current;
    velGesture.current = null;
    presence?.release();
    const p = live.current.pattern;
    const kind = live.current.laneKind;
    if (g?.values.size) remember({ [kind]: [...g.values.values()].at(-1)! });
    if (g?.values.size && p)
      updateNotes(
        p.id,
        [...g.values].map(([id, value]) => ({ id, patch: { [kind]: value } })),
        kind === "vel" ? "Change velocity of" : kind === "pan" ? "Change pan of" : "Change fine pitch of",
      );
    draw("notes");
  };

  /**
   * Commits a tool's result (notes changed, removed and added) as one edit. Afterwards the notes it
   * worked on that are still there, and the notes it added, are selected.
   */
  const applyTool = (label: string, r: { update?: NotePatch[]; remove?: string[]; add?: Omit<Note, "ch" | "by">[] }, targets: readonly Entry[] = []) => {
    const l = live.current;
    if (!l.pattern) return;
    const add = (r.add ?? []).map((n) => ({ ...n, ch: l.channel, mute: n.mute === true, step: n.step === true, slide: n.slide === true, porta: n.porta === true }));
    const remove = new Set((r.remove ?? []).filter((id) => !l.held.has(id)));
    const result = commands.editNotes(l.pattern.id, { update: r.update ?? [], remove: [...remove], add }, label);
    if (result)
      setSelected(
        new Set(
          [...targets.map((t) => t.id), ...(r.update ?? []).map((u) => u.id)]
            .filter((id) => !remove.has(id))
            .map((id) => result.moved.get(id) ?? id)
            .concat(result.made),
        ),
      );
  };
  /** The notes a tool works on: the selection, or every note of this channel in the loop. */
  const toolTargets = (): Entry[] => {
    const l = live.current;
    const pick = l.selected.size ? l.notes.filter((n) => l.selected.has(n.id)) : l.notes.filter((n) => n.note.tick < l.loopTicks);
    return pick.filter((n) => !l.held.has(n.id));
  };
  const runTool = (tool: "glue" | "chop" | "flipH" | "flipV") => {
    const l = live.current;
    const targets = toolTargets();
    if (!targets.length) return;
    if (tool === "glue") applyTool("Glue", glue(targets), targets);
    else if (tool === "chop") applyTool("Chop", chop(targets, l.snap), targets);
    else applyTool("Flip", { update: flip(targets, tool === "flipH" ? "time" : "pitch") }, targets);
  };
  /** New notes' marks from the toolbar (the Slide toggle). */
  const newMarks = () => (live.current.slideMode ? { slide: true as const } : {});

  const rulerTick = (x: number, fine: boolean) => {
    const tick = tickOfX(view(), x);
    return clamp(snapRound(tick, fine ? 1 : live.current.snap), 0, live.current.loopTicks);
  };

  const selectTimeRange = (a: number, b: number) => {
    const start = Math.min(a, b);
    const end = Math.max(a, b);
    setTimeSel(end > start ? [start, end] : null);
    setSelected(new Set(live.current.notes.filter(({ note }) => note.tick >= start && note.tick < end).map(({ id }) => id)));
    draw("all");
  };

  // ---------- Keyboard ----------
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const l = live.current;
    if (!l.pattern || (e.target as HTMLElement).closest("input, select")) return;
    const mod = e.ctrlKey || e.metaKey;
    const ids = [...l.selected].filter((id) => l.byId.has(id) && !l.held.has(id));
    const patternId = l.pattern.id;
    if ((e.key === "Delete" || e.key === "Backspace") && ids.length) {
      e.preventDefault();
      commands.deleteNotes(patternId, ids, (id) => l.held.has(id));
      setSelected(new Set());
    } else if (mod && e.key.toLowerCase() === "a") {
      e.preventDefault();
      setTimeSel(null);
      setSelected(new Set(l.notes.filter((n) => n.note.tick < l.loopTicks).map((n) => n.id)));
      draw("all");
    } else if (mod && (e.key.toLowerCase() === "c" || e.key.toLowerCase() === "x") && ids.length) {
      e.preventDefault();
      const sel = ids.map((id) => l.byId.get(id)!);
      const start = Math.min(...sel.map((n) => n.tick));
      clipboard = {
        start,
        // Every property (pan, fine pitch, slide, portamento, mute), except the channel and author.
        notes: sel.map((n) => {
          const copy: Record<string, unknown> = { ...n, tick: n.tick - start };
          delete copy.ch;
          delete copy.by;
          return copy as Omit<Note, "ch">;
        }),
      };
      if (e.key.toLowerCase() === "x") {
        commands.deleteNotes(patternId, ids, (id) => l.held.has(id), "Cut");
        setSelected(new Set());
      }
      announce({ text: `${e.key.toLowerCase() === "x" ? "Cut" : "Copied"} ${sel.length} note${sel.length === 1 ? "" : "s"}` });
    } else if (mod && e.key.toLowerCase() === "v" && clipboard) {
      e.preventDefault();
      // At the playhead if you've placed it in this pattern, otherwise where the notes came from.
      const t = engine.transport;
      const at = t.patternId === patternId && t.state !== "stopped" ? snapDown(engine.positionTick() ?? 0, l.snap) : clipboard.start;
      const pasted = clipboard.notes
        .map((n) => ({ ...n, ch: l.channel, tick: at + n.tick }))
        .filter((n) => n.tick < l.loopTicks);
      const newIds = commands.addNotes(patternId, pasted, "Paste");
      setSelected(new Set(newIds));
    } else if ((mod || e.shiftKey) && !e.altKey && e.key.toLowerCase() === "q") {
      // FL: Ctrl+Q quick quantize (starts and ends), Shift+Q starts only; the selection or all.
      e.preventDefault();
      const targets = toolTargets();
      applyTool("Quantize", { update: quantize(targets, { grid: l.snap, start: 1, end: mod ? 1 : 0 }, l.loopTicks) }, targets);
    } else if (e.altKey && !mod && e.code === "KeyQ") {
      e.preventDefault();
      setDialog({ kind: "quantize" });
    } else if (e.altKey && !mod && e.code === "KeyV") {
      // FL: Alt+V shows or hides ghost notes.
      e.preventDefault();
      setGhosts((g) => !g);
    } else if (mod && !e.shiftKey && e.key.toLowerCase() === "g") {
      e.preventDefault();
      runTool("glue");
    } else if (mod && !e.shiftKey && e.key.toLowerCase() === "u") {
      e.preventDefault();
      runTool("chop");
    } else if (e.shiftKey && !mod && !e.altKey && /^Digit[1-5]$/.test(e.code)) {
      e.preventDefault();
      setZoom(ZOOM_PRESETS[Number(e.code.slice(5)) - 1]!);
    } else if (mod && !e.shiftKey && e.key.toLowerCase() === "d") {
      // FL: Ctrl+D deselects (Ctrl+B duplicates).
      e.preventDefault();
      setSelected(new Set());
    } else if (mod && e.key.toLowerCase() === "b" && ids.length) {
      e.preventDefault();
      const sel = ids.map((id) => l.byId.get(id)!);
      const start = Math.min(...sel.map((n) => n.tick));
      const end = Math.max(...sel.map((n) => n.tick + n.len));
      const span = Math.max(l.snap, Math.ceil((end - start) / l.snap) * l.snap);
      const copies = sel
        .map((n) => ({ ...n, tick: n.tick + span }))
        .filter((n) => n.tick < Math.min(l.loopTicks, MAX_PATTERN_TICKS));
      const newIds = commands.addNotes(patternId, copies, "Duplicate");
      if (newIds.length) setSelected(new Set(newIds));
    } else if (mod && e.key.toLowerCase() === "l") {
      // Legato: each note runs to the start of the next later note (selected notes, or all).
      e.preventDefault();
      const targets = (l.selected.size ? ids : l.notes.filter((n) => n.note.tick < l.loopTicks && !l.held.has(n.id)).map((n) => n.id))
        .map((id) => ({ id, n: l.byId.get(id)! }))
        .sort((a, b) => a.n.tick - b.n.tick);
      const changes: NotePatch[] = [];
      for (const { id, n } of targets) {
        const next = targets.find((t) => t.n.tick > n.tick);
        const len = (next ? next.n.tick : l.loopTicks) - n.tick;
        if (next && len !== n.len) changes.push({ id, patch: { len } });
      }
      updateNotes(patternId, changes, "Legato");
    } else if (!mod && (e.key === "PageUp" || e.key === "PageDown")) {
      e.preventDefault();
      zoomBy(e.key === "PageUp" ? ZOOM_STEP : 1 / ZOOM_STEP);
    } else if (e.key === "Escape") {
      // Mid-drag, Escape cancels the drag (the notes stay where they were); otherwise it deselects.
      if (!cancelGesture()) selectTimeRange(0, 0);
    } else if (mod && e.key === "Enter" && ids.length) {
      e.preventDefault();
      const moving = ids.map((id) => l.byId.get(id)!);
      selectTimeRange(Math.min(...moving.map((n) => n.tick)), Math.min(l.loopTicks, Math.max(...moving.map((n) => n.tick + n.len))));
    } else if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)) {
      if (!e.shiftKey && !e.altKey && !mod) return;
      const horizontal = e.key === "ArrowRight" || e.key === "ArrowLeft";
      const dir = e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : -1;
      e.preventDefault();
      if (horizontal && mod && !e.shiftKey) {
        const range = timeSelection.current;
        if (!range) return;
        const width = range[1] - range[0];
        const start = clamp(range[0] + width * dir, 0, l.loopTicks - width);
        selectTimeRange(start, start + width);
        return;
      }
      const targets = l.selected.size || timeSelection.current
        ? ids
        : l.notes.filter(({ id, note }) => note.tick < l.loopTicks && !l.held.has(id)).map(({ id }) => id);
      if (!targets.length) return;
      const moving = targets.map((id) => l.byId.get(id)!);
      const ticks = moving.map((n) => n.tick);
      const rotate = horizontal && mod && e.shiftKey;
      const left = timeSelection.current?.[0] ?? snapDown(Math.min(...ticks), BAR_TICKS);
      const right = timeSelection.current?.[1] ?? Math.min(l.loopTicks, snapDown(Math.max(...ticks), BAR_TICKS) + BAR_TICKS);
      const span = right - left;
      const step = e.altKey ? Math.max(1, Math.round(1 / view().px)) : l.snap;
      const dPitch = horizontal ? 0 : groupLimit(dir * (mod ? 12 : 1), moving.map((n) => n.pitch), 0, PITCH_MAX);
      const dTick = horizontal ? rotate ? dir * l.snap : groupLimit(dir * step, ticks, 0, l.loopTicks - 1) : 0;
      if ((!dPitch && !dTick) || (rotate && span <= 0)) return;
      updateNotes(
        patternId,
        targets.map((id) => {
          const n = l.byId.get(id)!;
          return {
            id,
            patch: horizontal
              ? { tick: rotate ? left + (((n.tick - left + dTick) % span + span) % span) : n.tick + dTick }
              : { pitch: n.pitch + dPitch },
          };
        }),
        rotate ? "Rotate" : horizontal ? "Move" : "Transpose",
      );
    }
  };

  const channelNotes = (ch: number) => pattern?.notes.filter((n) => n.note.ch === ch).length ?? 0;
  const laneDrag = useRef<{ y: number; h: number } | null>(null);
  /** Moves notes outside the key to the nearest note in it: the selection, or the whole channel. */
  const fitToKey = () => {
    const key = props.projectKey;
    const l = live.current;
    if (!key || !l.pattern) return;
    const targets = [...(l.selected.size ? l.selected : new Set(l.notes.map((n) => n.id)))];
    const changes = targets.flatMap((id) => {
      const n = l.byId.get(id);
      const to = n ? snapToScale(n.pitch, key) : null;
      return n && to !== null && to !== n.pitch && !l.held.has(id) ? [{ id, patch: { pitch: to } }] : [];
    });
    if (changes.length) updateNotes(l.pattern.id, changes, "Fit to key:");
  };
  // The lane's canvas changes height: redraw it.
  useLayoutEffect(() => draw("notes"), [draw, laneH, laneKind]);

  const closeDialog = () => {
    setDialog(null);
    section.current?.focus({ preventScroll: true });
  };
  const renderDialog = (d: Dialog) => {
    const l = live.current;
    if (d.kind === "props") {
      const note = l.byId.get(d.id);
      if (!note) return null;
      return (
        <NotePropsDialog
          note={note}
          count={d.ids.length}
          onCancel={closeDialog}
          onApply={(edit: NoteEdit) => {
            closeDialog();
            if (!l.pattern || !Object.keys(edit).length) return;
            // One note: everything set as shown. Several: only what was changed, on each.
            const ids = d.ids.filter((id) => l.byId.has(id) && !l.held.has(id));
            updateNotes(l.pattern.id, ids.map((id) => ({ id, patch: edit })), "Change properties of");
            // New notes copy the values, not the marks.
            const kept: Partial<Note> = { ...edit } as Partial<Note>;
            for (const mark of ["mute", "slide", "porta"] as const) delete (kept as Record<string, unknown>)[mark];
            remember(kept);
          }}
        />
      );
    }
    if (d.kind === "quantize")
      return (
        <QuantizeDialog
          grid={TOOL_GRID_FOR(l.snap)}
          onCancel={closeDialog}
          onApply={(o) => {
            closeDialog();
            const targets = toolTargets();
            applyTool("Quantize", { update: quantize(targets, o, l.loopTicks) }, targets);
          }}
        />
      );
    if (d.kind === "arp")
      return (
        <ArpDialog
          onCancel={closeDialog}
          onApply={(o) => {
            closeDialog();
            const targets = toolTargets();
            applyTool("Arpeggiate", arpeggiate(targets, o, l.loopTicks), targets);
          }}
        />
      );
    if (d.kind === "strum")
      return (
        <StrumDialog
          onCancel={closeDialog}
          onApply={(time, up) => {
            closeDialog();
            const targets = toolTargets();
            applyTool("Strum", { update: strum(targets, time, up, l.loopTicks) }, targets);
          }}
        />
      );
    const range = timeSelection.current ?? [0, l.loopTicks];
    const low = l.notes.length ? Math.min(...l.notes.map((n) => n.note.pitch)) : 60;
    return (
      <RandomDialog
        low={low}
        onCancel={closeDialog}
        onApply={(o) => {
          closeDialog();
          const rest: Record<string, unknown> = { ...template.current };
          delete rest.len;
          applyTool("Randomize", { add: randomize(range[0], range[1], l.projectKey, o, { ...(rest as Omit<NewNoteT, "tick" | "len" | "pitch">), vel: template.current.vel ?? VEL_DEFAULT }) });
        }}
      />
    );
  };

  return (
    <section
      className="panel pianoroll"
      aria-label="Piano Roll"
      ref={section}
      tabIndex={-1}
      onKeyDown={onKeyDown}
    >
      <div className="panel-head">
        <h2>Piano Roll</h2>
        <TransportButton
          label={props.playingPattern ? "Pause pattern" : "Play pattern"}
          glyph={<PlayGlyph />}
          active={props.playingPattern}
          onClick={props.onPlayPattern}
        />
        <select
          className="pianoroll-channel"
          aria-label="Channel"
          value={channel}
          onChange={(e) => props.onChannel(Number(e.target.value) as ChannelIndex)}
          {...hint(`Editing ${def.name}`, "pick which channel's notes to edit")}
        >
          {props.channels
            .filter((c) => c.deleted === null)
            .map((c, i) => (
              <option key={c.ch} value={c.ch}>
                {`${i + 1} ${c.name} (${channelNotes(c.ch)})`}
              </option>
            ))}
        </select>
        <span className="pianoroll-swatch" style={{ background: color }} aria-hidden="true" />
        <ToolButton
          label="Draw"
          compact
          shortcutHint="P"
          glyph={<DrawGlyph />}
          active={tool === "draw"}
          accent={TOOL_ACCENTS.draw}
          onClick={() => props.onTool("draw")}
        />
        <ToolButton
          label="Paint"
          compact
          shortcutHint="B"
          glyph={<PaintGlyph />}
          active={tool === "paint"}
          accent={TOOL_ACCENTS.paint}
          onClick={() => props.onTool("paint")}
        />
        <ToolButton
          label="Delete"
          compact
          shortcutHint="D"
          glyph={<DeleteGlyph />}
          active={tool === "delete"}
          accent={TOOL_ACCENTS.delete}
          onClick={() => props.onTool("delete")}
        />
        <ToolButton
          label="Mute"
          compact
          shortcutHint="T"
          glyph={<MuteGlyph />}
          active={tool === "mute"}
          accent={TOOL_ACCENTS.mute}
          onClick={() => props.onTool("mute")}
        />
        <ToolButton
          label="Slice"
          compact
          shortcutHint="C"
          glyph={<SliceGlyph />}
          active={tool === "slice"}
          accent={TOOL_ACCENTS.slice}
          onClick={() => props.onTool("slice")}
        />
        <ToolButton
          label="Select"
          compact
          shortcutHint="E"
          glyph={<SelectGlyph />}
          active={tool === "select"}
          accent={TOOL_ACCENTS.select}
          onClick={() => props.onTool("select")}
        />
        <label
          className="pianoroll-snap"
          {...hint(`Snap · ${SNAPS[snapIndex]!.label}`, "hold Alt while dragging to ignore snap")}
        >
          <select
            value={snapIndex}
            onChange={(e) => setSnapIndex(Number(e.target.value))}
            aria-label="Snap"
          >
            {SNAPS.map((s, i) => (
              <option key={s.label} value={i}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        <label
          className="pianoroll-snap"
          {...hint(
            props.projectKey ? `Scale · ${ROOT_NAMES[props.projectKey.root]} ${SCALES.find((x) => x.id === props.projectKey!.scale)?.name}` : "Scale · none",
            "shades the notes outside the scale · shared with your partner",
          )}
        >
          <select
            aria-label="Scale"
            value={props.projectKey?.scale ?? ""}
            onChange={(e) =>
              props.onKey(e.target.value ? { root: props.projectKey?.root ?? 0, scale: e.target.value as ProjectKey["scale"] } : null)
            }
          >
            <option value="">(none)</option>
            {SCALES.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
          </select>
        </label>
        {props.projectKey && (
          <label className="pianoroll-snap" {...hint("Key", "the scale's root note · shared with your partner")}>
            Key
            <select
              aria-label="Key"
              value={props.projectKey.root}
              onChange={(e) => props.onKey({ root: Number(e.target.value), scale: props.projectKey!.scale })}
            >
              {ROOT_NAMES.map((name, i) => (
                <option key={name} value={i}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        )}
        <ToolButton
          label="Snap to scale"
          glyph={<MagnetGlyph />}
          compact
          active={scaleSnap && !!props.projectKey}
          disabled={!props.projectKey}
          onClick={() => setScaleSnap((on) => !on)}
          hintKeys={props.projectKey ? "drawn and moved notes land in the key · this screen only" : "pick a scale first"}
        />
        <ToolButton
          label="Ghosts"
          glyph={<GhostsGlyph />}
          compact
          active={ghosts}
          onClick={() => setGhosts((g) => !g)}
          shortcutHint="Alt+V"
          hintKeys="show the other channels' notes in this pattern, faintly · double-click one to edit its channel"
        />
        {slideMode && (
          <ToolButton
            label="Slide"
            glyph={<SlideGlyph />}
            compact
            active
            onClick={() => setSlideMode(false)}
            hintKeys="new notes are slide notes: they bend the sounding note to their pitch · click to stop"
          />
        )}
        <button
          className="toolbtn"
          data-compact="true"
          aria-label="Tools"
          aria-haspopup="menu"
          aria-expanded={toolsMenu !== null}
          disabled={!pattern}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setToolsMenu({ x: r.left, y: r.bottom + 2 });
          }}
          {...hint("Tools", "chord stamp, arpeggiate, strum, randomize, flip, glue, chop, quantize")}
        >
          <ToolsGlyph />
        </button>
        {stamp && (
          <label className="pianoroll-snap" {...hint(`Chord stamp · ${CHORDS.find((c) => c.id === stamp)?.name}`, "each note you draw places the chord · pick None to stop")}>
            <select aria-label="Chord stamp" value={stamp} onChange={(e) => setStamp(e.target.value || null)}>
              <option value="">None</option>
              {CHORDS.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <span className="panel-spacer" />
        <WindowButtons win={props.win} shortcut="Alt+3" />
      </div>
      <div className="editor-viewbar" style={{ marginLeft: KEYS_W }}>
        <div
          ref={overview}
          className="pianoroll-overview"
          onPointerDown={onOverviewDown}
          onPointerMove={onOverviewMove}
          onPointerUp={() => (overviewDrag.current = null)}
          onPointerCancel={() => (overviewDrag.current = null)}
          {...hint("Overview", "drag the bar to scroll · drag its ends to zoom · click to jump")}
        >
          <canvas ref={overviewMap} className="pianoroll-overview-map" aria-hidden="true" />
          <div ref={overviewThumb} className="pianoroll-overview-thumb" aria-hidden="true">
            <i />
            <i />
          </div>
        </div>
          <div className="pianoroll-zoom" role="group" aria-label="Row height">
            <button
              className="toolbtn"
              aria-label="Shorter rows"
              disabled={rowH <= ROW_H_MIN}
              onClick={() => rowZoomBy(1 / 1.15)}
              {...hint(`Row height ${rowH} px`, "Ctrl+Shift+wheel over the grid changes it around the mouse")}
            >
              <ShorterRowsGlyph />
            </button>
            <button
              className="toolbtn"
              aria-label="Taller rows"
              disabled={rowH >= ROW_H_MAX}
              onClick={() => rowZoomBy(1.15)}
              {...hint(`Row height ${rowH} px`, "taller rows show every note name on the keys")}
            >
              <TallerRowsGlyph />
            </button>
          </div>
          <div className="pianoroll-zoom" role="group" aria-label="Zoom">
            <button
              className="toolbtn"
              aria-label="Zoom out"
              disabled={zoom <= ZOOM_MIN}
              onClick={() => zoomBy(1 / ZOOM_STEP)}
              {...hint("Zoom out", "Ctrl+wheel over the grid zooms around the mouse")}
            >
              <ZoomOutGlyph />
            </button>
            <button
              className="toolbtn num"
              aria-label={`Zoom ${Math.round(zoom * 100)}%, fit loop to width`}
              onClick={() => setZoom(1)}
              {...hint(`Zoom ${Math.round(zoom * 100)}%`, "click to fit the loop to the width")}
            >
              {Math.round(zoom * 100)}%
            </button>
            <button
              className="toolbtn"
              aria-label="Zoom in"
              disabled={zoom >= ZOOM_MAX}
              onClick={() => zoomBy(ZOOM_STEP)}
              {...hint("Zoom in", "Ctrl+wheel over the grid zooms around the mouse")}
            >
              <ZoomInGlyph />
            </button>
          </div>
          <ToolButton
            label="Fit"
            glyph={<FitViewGlyph />}
            onClick={fitPattern}
            hintKeys="show the whole pattern and its visible notes"
          />
      </div>
      <div className="pianoroll-body">
        <canvas ref={gridCanvas} className="pianoroll-canvas" aria-hidden="true" />
        <canvas ref={notesCanvas} className="pianoroll-canvas" aria-hidden="true" />
        <div ref={playhead} className="pianoroll-playhead" style={{ display: "none" }} />
        <div
          ref={scroller}
          className="pianoroll-scroller"
          role="application"
          aria-label={`Piano Roll grid, ${def.name}, ${notes.length} notes`}
          data-hint={def.name}
          onPointerDown={(e) => {
            if (!e.isPrimary) return; // a second finger doesn't replace the drag
            cancelGesture(); // a gesture still open (its release was lost) is dropped, not committed
            gesturePointer.current = e.pointerId;
            onPointerDown(e);
          }}
          onPointerMove={(e) => {
            if (gesture.current) {
              if (e.pointerId !== gesturePointer.current) return;
              // The release never arrived (another window took it): drop the drag.
              if (e.pointerType === "mouse" && e.buttons === 0) {
                cancelGesture();
                return;
              }
            }
            onPointerMove(e);
          }}
          onLostPointerCapture={(e) => {
            if (gesture.current && e.pointerId === gesturePointer.current) cancelGesture();
          }}
          onPointerUp={(e) => {
            if (gesture.current && e.pointerId !== gesturePointer.current) return;
            gesturePointer.current = null;
            onPointerUp(e);
          }}
          onPointerCancel={() => cancelGesture()}
          onPointerLeave={() => {
            if (scroller.current) scroller.current.style.cursor = "default";
            presence?.setHover(null);
            presence?.setPointer(null);
          }}
          onDoubleClick={onDoubleClick}
          onContextMenu={(e) => e.preventDefault()}
          onWheel={onWheel}
          onScroll={() => draw("all")}
        >
          <div style={{ width: KEYS_W + loopTicks * view().px + 8, height: RULER_H + contentHeight(rowH) }} />
        </div>
      </div>
      <div
        className="pianoroll-lane-grip"
        role="separator"
        aria-orientation="horizontal"
        aria-label="Lane height"
        aria-valuenow={laneH}
        aria-valuemin={LANE_H_MIN}
        aria-valuemax={LANE_H_MAX}
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            e.stopPropagation();
            setLaneH(laneH + (e.key === "ArrowUp" ? 8 : -8));
          }
        }}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          laneDrag.current = { y: e.clientY, h: laneH };
        }}
        onPointerMove={(e) => {
          const d = laneDrag.current;
          if (d) setLaneH(d.h + d.y - e.clientY);
        }}
        onPointerUp={() => (laneDrag.current = null)}
        onPointerCancel={() => (laneDrag.current = null)}
        {...hint(`Lane height ${laneH} px`, "drag up or down to resize the lane")}
      />
      <div className="pianoroll-lane">
        <select
          className="pianoroll-lane-kind"
          aria-label="Lane"
          value={laneKind}
          style={{ width: KEYS_W - 8 }}
          onChange={(e) => setLaneKind(e.target.value as LaneKind)}
          {...hint("Lane", "what the lane under the grid shows and edits")}
        >
          {LANES.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
            </option>
          ))}
        </select>
        <canvas
          ref={velCanvas}
          className="pianoroll-vel"
          style={{ height: laneH }}
          onPointerDown={onVelDown}
          onPointerMove={onVelMove}
          onPointerUp={onVelUp}
          onPointerCancel={onVelUp}
          {...hint(
            LANES.find((x) => x.id === laneKind)!.name,
            `drag a stem to set it · drag a selected stem to set all selected · Shift+drag to draw${laneKind === "vel" ? "" : " · near the centre line: 0"}`,
          )}
        />
      </div>
      {toolsMenu && (
        <Menu
          x={toolsMenu.x}
          y={toolsMenu.y}
          onClose={() => {
            setToolsMenu(null);
            section.current?.focus({ preventScroll: true });
          }}
          items={[
            { label: stamp ? "Chord stamp: off" : "Chord stamp", run: () => setStamp(stamp ? null : "maj") },
            { label: slideMode ? "Slide notes: off" : "Slide notes", run: () => setSlideMode((on) => !on) },
            { label: "Fit to key", disabled: !props.projectKey, run: fitToKey },
            { label: "Arpeggiate", run: () => setDialog({ kind: "arp" }) },
            { label: "Strum", run: () => setDialog({ kind: "strum" }) },
            { label: "Randomize", run: () => setDialog({ kind: "random" }) },
            { label: "Flip horizontally", run: () => runTool("flipH") },
            { label: "Flip vertically", run: () => runTool("flipV") },
            { label: "Glue (Ctrl+G)", run: () => runTool("glue") },
            { label: "Chop (Ctrl+U)", run: () => runTool("chop") },
            { label: "Quantize (Alt+Q)", run: () => setDialog({ kind: "quantize" }) },
          ]}
        />
      )}
      {dialog && renderDialog(dialog)}
    </section>
  );
}

/** Where a note ends up under a move or resize gesture, kept inside the pattern. */
function applyGesture(
  n: Note,
  g: { kind: "move" | "resize"; dTick: number; dPitch: number },
  loopTicks: number,
): Note {
  if (g.kind === "resize") {
    return { ...n, len: clamp(n.len + g.dTick, 1, loopTicks - n.tick) };
  }
  const tick = clamp(n.tick + g.dTick, 0, loopTicks - 1);
  return {
    ...n,
    tick,
    pitch: clamp(n.pitch + g.dPitch, 0, PITCH_MAX),
    len: Math.min(n.len, loopTicks - tick),
  };
}
