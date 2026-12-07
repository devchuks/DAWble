/**
 * Arrangement (FL Studio's Playlist): patterns placed as clips on 16 tracks to build a song.
 *
 * Mouse, as in FL: click an empty spot to place the picked audio clip or pattern (drag before letting go to
 * move it); drag a clip to move it, across tracks too; drag its right edge to resize (longer
 * repeats the pattern); right-click or right-drag deletes; Ctrl+drag draws a selection box;
 * clicking a clip selects its pattern, double-clicking opens it in the Piano Roll; Alt turns off
 * snap; click or drag the ruler to move the song playhead (switches to Song mode); click a track's
 * light to mute it on this screen only; double-click a track name to rename it (shared). Ctrl+wheel
 * zooms the width around the mouse. Dragging near an edge scrolls.
 * Keys: Delete, Ctrl+A select all, Ctrl+D deselect, Shift+I invert, Shift+C select clips of the
 * same pattern or sample, Ctrl+C/X/V copy/cut/paste (at the song playhead if placed, otherwise just
 * after the copied clips), Ctrl+B duplicate to the right, Shift+arrows move the selection (left and
 * right by the snap, up and down a track), Esc deselects.
 * Tools (FL's Playlist, keys act on the focused window): Draw P, Paint B (drag to paint copies),
 * Delete D, Mute T, Slice C (drag down to cut several tracks), Select E, Slip S (slide what's
 * inside a clip). Shift+drag a clip copies it. Drag a pattern from the pattern list onto a track to
 * place it. A pattern clip's left edge trims it (it then starts part-way into the pattern).
 *
 * Clips you're pressing on are locked for your partner (dashed outline in your colour), and your
 * drags show live on their screen, as for notes in the Piano Roll.
 *
 * Each gesture is one command on release (one edit, one undo step), like the Piano Roll.
 */
import { groupLimit } from "../groupMove";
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
  type PointerEvent, type ReactNode, type DragEvent as ReactDragEvent } from "react";
import {
  BAR_TICKS,
  CLIP_FADE_MAX_MS,
  CLIP_GAIN_MAX,
  CLIP_GAIN_MIN,
  PPQ,
  SONG_MAX_TICKS,
  STEP_TICKS,
  TRACK_COUNT,
  TRACK_NAME_MAX,
  audioStretchMode,
  clipSpeedAtTempo,
  defaultTrackName,
  isAudioClip,
  type AudioClip,
  type ChannelInfo,
  type Clip, isPatternClip, isAutoClip, CLIP_SPEED_MAX, CLIP_SPEED_MIN } from "../../../shared/schema";
import type { SampleEntry } from "../../../shared/model";
import { samples as sampleStore } from "../../samples/browser";
import { isSampleDrag, samplesFromDrop, statusText } from "../../samples/import";
import { silenceBounds } from "../../samples/peaks";
import { Menu } from "../../ui/Menu";
import type { ClipEntry, PatternSnapshot } from "../../../shared/doc";
import type { ClipPatch, Commands, NewSample } from "../../../shared/commands";
import { clipsHeldBy, usePeersBy, type Peer, type PresenceClient } from "../../collab/presence";
import { engine } from "../../audio/engine";
import { SONG_ID } from "../../audio/program";
import { announce, hint } from "../../ui/hint";
import { usePlayheadFrame } from "../playback";
import { positionLabel } from "../pianoroll/geometry";
import { readPalette, type Palette } from "../pianoroll/draw";
import { AUTO_POINT_HIT_PX, autoArea, drawArrangement, gainLabel, TITLE_H } from "./draw";
import {
  BAR_PX_DEFAULT,
  BAR_PX_MAX,
  BAR_PX_MIN,
  DEFAULT_SNAP,
  resolveSnap,
  snapEdgeDelta,
  HEADER_W,
  RESIZE_PX,
  RULER_H,
  SNAPS,
  TRACK_H,
  TRACK_HEIGHT_KEY,
  TRACK_H_MAX,
  TRACK_H_MIN,
  contentH,
  contentBars,
  snapDown,
  snapRound,
  tickOfX,
  trackOfY,
  xOfTick,
  yOfTrack,
  type View,
} from "./geometry";
import { edgeSpeed } from "../../ui/edgeScroll";
import { toolCursor } from "../../ui/cursors";
import {
  DeleteGlyph,
  DrawGlyph,
  MuteGlyph,
  PaintGlyph,
  SelectGlyph,
  ShorterRowsGlyph,
  SliceGlyph,
  SlipGlyph,
  StretchGlyph,
  TallerRowsGlyph,
  ZoomInGlyph,
  ZoomOutGlyph,
} from "../../ui/icons";
import { TOOL_ACCENTS } from "../../ui/accents";
import { ColorPicker } from "../../ui/ColorPicker";
import { PATTERN_DRAG } from "../../ui/PatternItem";
import { ToolButton } from "../../ui/ToolButton";
import { estimateTempo, fitAudioClip, tempoFromName } from "./clipTempo";
import { ClipTempoDialog } from "./ClipTempoDialog";
import { useDisplayVersion } from "../../ui/display";
import { usePartnerHighlights } from "../../ui/theme";

interface ArrangementProps {
  clips: readonly ClipEntry[];
  /** Every pattern, binned ones too (their clips are drawn hatched). */
  patterns: readonly PatternSnapshot[];
  /** The pattern a click places. */
  selectedPatternId: string | null;
  onSelectPattern: (id: string) => void;
  pickedAudio: { id: string; clip: AudioClip } | null;
  onPickAudio: (id: string, clip: AudioClip) => void;
  /** Double-click: select the pattern and show it in the Piano Roll. */
  onOpenPattern: (id: string) => void;
  commands: Commands;
  mutedTracks: ReadonlySet<number>;
  onToggleTrackMute: (track: number) => void;
  /** Length of the song (where it repeats from the start). */
  songTicks: number;
  /** Moves the song playhead (switching to Song mode); `final` on release. */
  onSeek: (tick: number, final: boolean) => void;
  /** While following a partner: their pointer here, kept in view. */
  follow?: { tick: number; track: number } | null;
  /** The time selection on the ruler changed (null: cleared). Song playback loops it (FL Studio). */
  onTimeSelection?: (range: readonly [number, number] | null) => void;
  peers: readonly Peer[];
  /** Where to publish clip locks and drags; absent for a device project. */
  presence?: PresenceClient;
  /** Every channel (deleted ones flagged), for clip previews. */
  channels: readonly ChannelInfo[];
  /** Shared track names; null where a track hasn't been named. */
  trackNames: readonly (string | null)[];
  /** Float/Dock and Maximise. */
  win: WindowControls;
  /** The project's samples (audio clips show their names). */
  samples: readonly SampleEntry[];
  /** Tempo: audio plays at its own speed, so a clip's ticks become milliseconds through it. */
  bpm: number;
  /** What an automation clip moves, in words. */
  autoLabel: (target: string) => string;
  /** The Arrangement's tool (FL's Playlist tools); its keys act when this window has focus. */
  tool: ArrangementTool;
  onTool: (tool: ArrangementTool) => void;
}

export type ArrangementTool = "draw" | "paint" | "delete" | "mute" | "slice" | "select" | "slip";

type Gesture =
  /** `clone`: Shift+drag copies the clips instead (a click without moving toggles `toggle` in the selection). */
  | { kind: "move"; ids: string[]; startTick: number; startTrack: number; dTick: number; dTrack: number; moved: boolean; anchor: string; clone?: boolean; toggle?: string }
  /** Paint tool: copies of the clip side by side, as far as the pointer goes. */
  | { kind: "paint"; base: Clip; clips: Clip[] }
  /** Mute tool: the clips the drag has passed over (each flips). */
  | { kind: "mute"; ids: Set<string> }
  /** Slice tool: cuts at `tick` across the tracks the drag covers. */
  | { kind: "slice"; tick: number; y0: number; y1: number }
  | { kind: "resize"; ids: string[]; startTick: number; dTick: number; moved: boolean; anchor: string; stretch?: boolean }
  | { kind: "place"; clip: Clip; offset: number }
  | { kind: "erase"; ids: Set<string> }
  | { kind: "marquee"; x0: number; y0: number; x1: number; y1: number; additive: boolean }
  | { kind: "pan"; x: number; y: number; left: number; top: number }
  /** A press on the ruler: a click seeks; dragging past a few pixels selects time instead. */
  | { kind: "seek"; x0: number; tick: number }
  | { kind: "time"; start: number; end: number }
  /** Audio clips: the left edge trims the start (later in the file); Alt+drag slips the audio. */
  | { kind: "trim"; ids: string[]; startTick: number; dTick: number; moved: boolean; anchor: string; stretch?: boolean }
  | { kind: "slip"; ids: string[]; startTick: number; dTick: number; moved: boolean; anchor: string }
  | { kind: "fade"; id: string; side: "in" | "out"; startX: number; ms: number; moved: boolean }
  | { kind: "gain"; id: string; startY: number; startDb: number; db: number; moved: boolean }
  /** Dragging one point of an automation clip's curve. */
  | { kind: "point"; id: string; index: number; t: number; v: number; moved: boolean };

/** Where on a clip the pointer is: what dragging there does. */
type ClipPart = "body" | "right" | "left" | "fadeIn" | "fadeOut" | "title" | "point";
type ClipHit = { id: string; clip: Clip; edge: boolean; part: ClipPart; point?: number };
/** Fade handles: this square at each top corner of an audio clip. */
const FADE_HANDLE_PX = 12;
/** Gain: dB per pixel dragged on the title strip. */
const DB_PER_PX = 0.25;

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** Copied clips, relative to the earliest one. */
let clipboard: { clips: Clip[]; start: number; end: number } | null = null;

/** How far from an edge (px) dragging starts to scroll, and the fastest scroll per frame. */
/** Fastest scroll per frame while dragging past an edge (see edgeScroll.ts). */
const EDGE_MAX = 14;
/** Clicking within this many pixels of a track header's left edge toggles its mute light. */
const MUTE_HIT_W = 26;

/** What gesture handlers read from a pointer event; edge scrolling replays the last one. */
interface PointerLike {
  clientX: number;
  clientY: number;
  altKey: boolean;
}

type EditGesture = Extract<Gesture, { kind: "move" | "resize" | "trim" | "slip" }>;
const isEdit = (g: Gesture | null): g is EditGesture =>
  !!g && (g.kind === "move" || g.kind === "resize" || g.kind === "trim" || g.kind === "slip");

/**
 * Where a clip ends up under a gesture, kept inside the song's limits. Trim and slip only change
 * audio clips: trimming the start moves the clip's start and how far into the file it begins;
 * slipping moves the audio under a clip that stays put. `msPerTick` converts (audio plays at its
 * own speed).
 */
function applyGesture(c: Clip, g: EditGesture, msPerTick: number, patLen: (pattern: string) => number): Clip {
  if ((g.kind === "trim" || g.kind === "slip") && isPatternClip(c)) {
    // A pattern clip starts part-way into its pattern: trimming its left edge or slipping moves that
    // point. A repeating clip wraps round its pattern; a play-once clip stops at the pattern's start.
    const start = c.start ?? 0;
    const len = Math.max(1, patLen(c.pattern));
    const wrap = (s: number) => (c.once ? Math.max(0, s) : ((s % len) + len) % len);
    if (g.kind === "slip") return { ...c, start: wrap(start - g.dTick) };
    const d = clamp(g.dTick, c.once ? Math.max(-c.tick, -start) : -c.tick, c.len - 1);
    return { ...c, tick: c.tick + d, len: c.len - d, start: wrap(start + d) };
  }
  if ((g.kind === "resize" || g.kind === "trim") && g.stretch && isAudioClip(c)) {
    // Keep the same source range while moving one edge.
    const speed0 = c.speed ?? 1;
    const minLen = Math.ceil((c.len * speed0) / CLIP_SPEED_MAX);
    const maxLen = Math.floor((c.len * speed0) / CLIP_SPEED_MIN);
    const left = g.kind === "trim";
    const available = left ? c.tick + c.len : SONG_MAX_TICKS - c.tick;
    const len = clamp(left ? c.len - g.dTick : c.len + g.dTick, Math.max(1, minLen), Math.min(maxLen, available));
    const tick = left ? c.tick + c.len - len : c.tick;
    return { ...c, tick, len, speed: Number(((speed0 * c.len) / len).toFixed(4)), stretchMode: audioStretchMode(c) };
  }
  if (g.kind === "resize") return { ...c, len: clamp(c.len + g.dTick, 1, SONG_MAX_TICKS - c.tick) };
  if (g.kind === "trim") {
    if (!isAudioClip(c)) return c;
    // Not before the file's start, nor past the clip's end.
    const fileMsPerTick = msPerTick * clipSpeedAtTempo(c, 60000 / (msPerTick * PPQ));
    const d = clamp(g.dTick, Math.max(-c.tick, -Math.floor(c.offset / fileMsPerTick)), c.len - 1);
    return { ...c, tick: c.tick + d, len: c.len - d, offset: Math.max(0, Math.round(c.offset + d * fileMsPerTick)) };
  }
  if (g.kind === "slip") {
    if (!isAudioClip(c)) return c;
    const fileMsPerTick = msPerTick * clipSpeedAtTempo(c, 60000 / (msPerTick * PPQ));
    return { ...c, offset: Math.max(0, Math.round(c.offset - g.dTick * fileMsPerTick)) };
  }
  const tick = clamp(c.tick + g.dTick, 0, SONG_MAX_TICKS - c.len);
  return { ...c, tick, track: clamp(c.track + g.dTrack, 0, TRACK_COUNT - 1) };
}

/** A pattern's length in ticks, from a pattern map (for clips that start part-way into it). */
const patLenIn = (byPattern: ReadonlyMap<string, PatternSnapshot>) => (id: string) => (byPattern.get(id)?.lengthSteps ?? 16) * STEP_TICKS;

/** A clip as presence sends it while dragging: audio clips have no pattern (""). */
const dragClip = (id: string, c: Clip) => ({ id, pattern: isPatternClip(c) ? c.pattern : "", track: c.track, tick: c.tick, len: c.len });

/** FL's Playlist tools, in FL's order, with their keys. */
const ARRANGEMENT_TOOLS: readonly { id: ArrangementTool; label: string; key: string; glyph: ReactNode; hint: string }[] = [
  { id: "draw", label: "Draw", key: "P", glyph: <DrawGlyph />, hint: "click to place the picked pattern or sound · drag a clip to move it" },
  { id: "paint", label: "Paint", key: "B", glyph: <PaintGlyph />, hint: "drag right to place copies side by side" },
  { id: "delete", label: "Delete", key: "D", glyph: <DeleteGlyph />, hint: "click or drag over clips to delete them" },
  { id: "mute", label: "Mute", key: "T", glyph: <MuteGlyph />, hint: "click or drag over clips to mute or unmute them" },
  { id: "slice", label: "Slice", key: "C", glyph: <SliceGlyph />, hint: "click a clip to cut it · drag down to cut several tracks" },
  { id: "select", label: "Select", key: "E", glyph: <SelectGlyph />, hint: "drag to select clips" },
  { id: "slip", label: "Slip", key: "S", glyph: <SlipGlyph />, hint: "drag a clip to slide what's inside it" },
];

export function Arrangement(props: ArrangementProps) {
  const { clips, patterns, commands, mutedTracks, songTicks, onSeek, presence, trackNames } = props;
  // Only the presence this editor draws: a partner's pointer elsewhere doesn't redraw it.
  const showPartners = usePartnerHighlights();
  const peers = usePeersBy(props.peers, (p) => [
    showPartners,
    p.presence.clipHold,
    p.presence.clipDrag,
    p.presence.pointer?.panel === "arrangement" ? p.presence.pointer : null,
  ]);
  const [snapIndex, setSnapIndex] = useState(DEFAULT_SNAP);
  const [barPx, setBarPx] = useState(BAR_PX_DEFAULT);
  /** Track height (vertical zoom), remembered on this browser. */
  const [trackH, setTrackHRaw] = useState(() => {
    try {
      const v = Number(localStorage.getItem(TRACK_HEIGHT_KEY));
      return Number.isFinite(v) && v >= TRACK_H_MIN && v <= TRACK_H_MAX ? v : TRACK_H;
    } catch {
      return TRACK_H;
    }
  });
  const setTrackH = (h: number) => {
    const next = Math.round(clamp(h, TRACK_H_MIN, TRACK_H_MAX));
    setTrackHRaw(next);
    try {
      localStorage.setItem(TRACK_HEIGHT_KEY, String(next));
    } catch {
      /* not remembered */
    }
  };
  const trackHNow = useRef(trackH);
  trackHNow.current = trackH;
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  /** Renaming a clip's pattern in place (its name strip), or null. */
  const [clipRename, setClipRename] = useState<{ pattern: string; name: string; left: number; top: number; width: number } | null>(null);
  /** The colour picker for a pattern (from a clip's menu), or null. */
  const [colorFor, setColorFor] = useState<{ pattern: string; x: number; y: number } | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const section = useRef<HTMLElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const playhead = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const palette = useRef<Palette | null>(null);
  const frame = useRef(0);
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
    gesture.current = null;
    gesturePointer.current = null;
    lastPointer.current = null;
    cancelAnimationFrame(edgeFrame.current);
    presence?.release();
    draw();
    return true;
  };
  const cancelNow = useRef(cancelGesture);
  cancelNow.current = cancelGesture;
  useEffect(() => {
    const onBlur = () => cancelNow.current();
    window.addEventListener("blur", onBlur);
    return () => window.removeEventListener("blur", onBlur);
  }, []);
  const [renaming, setRenaming] = useState<number | null>(null);
  /** FL's "Stretch audio when dragging": edge drags on audio clips stretch instead of trim. This screen only. */
  const [stretchMode, setStretchMode] = useState(false);
  const [clipMenu, setClipMenu] = useState<{ x: number; y: number; id: string; tick: number } | null>(null);
  const [tempoClip, setTempoClip] = useState<string | null>(null);
  const [dropping, setDropping] = useState(false);
  const msPerTick = 60000 / (props.bpm * PPQ);
  const sampleNames = useMemo(() => new Map(props.samples.map((s) => [s.id, s.info])), [props.samples]);

  /** The chosen snap: 0 for "Line" (resolved per zoom through `live.current.snap`). */
  const snapSetting = SNAPS[snapIndex]!.ticks;
  const byPattern = useMemo(() => new Map(patterns.map((p) => [p.id, p])), [patterns]);
  const byId = useMemo(() => new Map(clips.map((c) => [c.id, c.clip])), [clips]);
  // Clips a partner is pressing on are locked until they let go; their drags are drawn live.
  const held = useMemo(() => clipsHeldBy(peers), [peers]);
  const remote = useMemo(
    () => peers.flatMap((p) => (showPartners && p.presence.clipDrag ? [{ color: p.color as string, clips: p.presence.clipDrag.clips }] : [])),
    [peers, showPartners],
  );
  const cursors = useMemo(
    () =>
      peers.flatMap((p) => {
        const c = p.presence.pointer;
        return showPartners && c?.panel === "arrangement" ? [{ color: p.color as string, name: p.presence.user.name, tick: c.x, track: c.y }] : [];
      }),
    [peers, showPartners],
  );
  const liveChannels = useMemo(
    () => new Map(props.channels.filter((c) => c.deleted === null).map((c) => [c.ch, c])),
    [props.channels],
  );
  const picked = props.pickedAudio && (byId.get(props.pickedAudio.id) ?? props.pickedAudio.clip);
  const audio = picked && isAudioClip(picked) ? picked : null;
  const audioChannel = audio?.channel === undefined ? undefined : liveChannels.get(audio.channel);
  const sampleId = audio?.channel === undefined ? audio?.sample : audioChannel?.sample;
  const audioInfo = sampleId ? sampleNames.get(sampleId) : undefined;
  const pattern = props.selectedPatternId ? byPattern.get(props.selectedPatternId) : undefined;
  const placementSource = audio && audioInfo && sampleId
    ? { ...audio, sample: sampleId, mute: undefined }
    : pattern?.deleted === null ? { pattern: pattern.id, len: pattern.lengthSteps * STEP_TICKS } : null;
  const placementName = audio && audioInfo ? audioChannel?.name ?? audioInfo.name : pattern?.name;
  const snapshotNow = {
    clips,
    byId,
    byPattern,
    selected,
    get snap() {
      return resolveSnap(snapSetting, view().px);
    },
    mutedTracks, songTicks, placementSource, placementName, held, remote, cursors, trackNames, liveChannels, msPerTick, sampleNames, autoLabel: props.autoLabel, stretchMode, tool: props.tool };
  const live = useRef(snapshotNow);
  live.current = snapshotNow;
  const apply = (c: Clip, g: EditGesture) => applyGesture(c, g, live.current.msPerTick, patLenIn(live.current.byPattern));
  const barPxNow = useRef(barPx);
  barPxNow.current = barPx;

  const view = useCallback((): View => {
    const el = scroller.current;
    return {
      px: barPxNow.current / BAR_TICKS,
      scrollLeft: el?.scrollLeft ?? 0,
      scrollTop: el?.scrollTop ?? 0,
      width: el?.clientWidth ?? 0,
      height: el?.clientHeight ?? 0,
      trackH: trackHNow.current,
    };
  }, []);

  /** A fade or gain drag, shown before it is committed. */
  const liveEdit = (c: Clip, g: Extract<Gesture, { kind: "fade" | "gain" | "point" }>): Clip => {
    if (g.kind === "point") return isAutoClip(c) ? { ...c, points: c.points.map((pt, i) => (i === g.index ? { t: g.t, v: g.v } : pt)) } : c;
    if (!isAudioClip(c)) return c;
    if (g.kind === "gain") return { ...c, gain: g.db };
    return g.side === "in" ? { ...c, fadeIn: g.ms } : { ...c, fadeOut: g.ms };
  };

  // ---------- Drawing ----------
  const draw = useCallback(() => {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      const c = canvas.current;
      const v = view();
      if (!c || !v.width || !v.height) return;
      palette.current ??= readPalette();
      const dpr = window.devicePixelRatio || 1;
      if (c.width !== Math.round(v.width * dpr) || c.height !== Math.round(v.height * dpr)) {
        c.width = Math.round(v.width * dpr);
        c.height = Math.round(v.height * dpr);
        c.style.width = `${v.width}px`;
        c.style.height = `${v.height}px`;
      }
      const ctx = c.getContext("2d")!;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const l = live.current;
      const g = gesture.current;
      const cloning = g?.kind === "move" && g.clone && g.moved;
      const shown =
        isEdit(g) && g.moved && !cloning
          ? l.clips.map((e) => (g.ids.includes(e.id) ? { id: e.id, clip: applyGesture(e.clip, g, l.msPerTick, patLenIn(l.byPattern)) } : e))
          : g && (g.kind === "fade" || g.kind === "gain" || g.kind === "point") && g.moved
            ? l.clips.map((e) => (e.id === g.id ? { id: e.id, clip: liveEdit(e.clip, g) } : e))
            : g?.kind === "mute"
              ? l.clips.map((e) => (g.ids.has(e.id) ? { id: e.id, clip: e.clip.mute ? { ...e.clip, mute: undefined } : { ...e.clip, mute: true as const } } : e))
              : l.clips;
      const drafts =
        g?.kind === "place"
          ? [g.clip]
          : g?.kind === "paint"
            ? g.clips
            : cloning && isEdit(g)
              ? g.ids.flatMap((id) => {
                  const c = l.byId.get(id);
                  return c ? [applyGesture(c, g, l.msPerTick, patLenIn(l.byPattern))] : [];
                })
              : [];
      drawOverviewRef.current(v, palette.current);
      drawArrangement(ctx, v, palette.current, {
        clips: shown,
        patterns: l.byPattern,
        selected: l.selected,
        drafts,
        slice: g?.kind === "slice" ? g : null,
        erasing: g?.kind === "erase" ? g.ids : new Set(),
        mutedTracks: l.mutedTracks,
        songTicks: l.songTicks,
        marquee: g?.kind === "marquee" ? g : null,
        timeSelection: g?.kind === "time" ? ([Math.min(g.start, g.end), Math.max(g.start, g.end)] as const) : timeSelection.current,
        held: new Map([...l.held].map(([id, peer]) => [id, peer.color as string])),
        remote: l.remote,
        cursors: l.cursors,
        trackNames: l.trackNames,
        channels: l.liveChannels,
        msPerTick: l.msPerTick,
        autoLabel: l.autoLabel,
        snap: l.snap,
        sample: (id) => {
          const audio = sampleStore.get(id);
          return {
            name: l.sampleNames.get(id)?.name ?? "Sample",
            peaks: sampleStore.peaks(id),
            energy: sampleStore.energy(id),
            rate: audio?.sampleRate ?? 48000,
            status: statusText(sampleStore.status(id)),
          };
        },
      });
    });
  }, [view]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setSize({ width: el.clientWidth, height: el.clientHeight }));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  // Colours come from the theme: read them again when it changes.
  const theme = useTheme();
  useLayoutEffect(() => {
    palette.current = null;
  }, [theme]);
  const display = useDisplayVersion();
  // Following a partner: their pointer stays in view (scrolls when it leaves the visible part).
  const followTick = props.follow?.tick;
  const followTrack = props.follow?.track;
  useEffect(() => {
    const el = scroller.current;
    if (!el || followTick === undefined || followTrack === undefined) return;
    const v = view();
    const x = followTick * v.px - el.scrollLeft;
    const visibleW = el.clientWidth - HEADER_W;
    if (x < 0 || x > visibleW - 24) el.scrollLeft = Math.max(0, followTick * v.px - visibleW / 2);
    const y = followTrack * v.trackH - el.scrollTop;
    if (y < 0 || y > el.clientHeight - RULER_H - v.trackH) el.scrollTop = Math.max(0, followTrack * v.trackH - (el.clientHeight - RULER_H) / 2);
  }, [followTick, followTrack, view]);
  useLayoutEffect(draw, [draw, size, barPx, trackH, snapSetting, display, clips, patterns, selected, mutedTracks, songTicks, held, remote, cursors, trackNames, theme, liveChannels, msPerTick, sampleNames]);
  // A sample's file or peaks arriving (a partner's upload) redraws its clips.
  useEffect(() => sampleStore.subscribe(draw), [draw]);

  // Drop selected ids that no longer exist (deleted by undo or by your partner).
  useEffect(() => {
    if ([...selected].some((id) => !byId.has(id))) setSelected(new Set([...selected].filter((id) => byId.has(id))));
  }, [byId, selected]);

  // ---------- Zoom ----------
  const zoomAnchor = useRef<{ tick: number; x: number } | null>(null);
  const zoomBy = useCallback(
    (factor: number, x?: number) => {
      const v = view();
      const at = x ?? HEADER_W + (v.width - HEADER_W) / 2;
      zoomAnchor.current = { tick: tickOfX(v, at), x: at };
      setBarPx((b) => clamp(b * factor, BAR_PX_MIN, BAR_PX_MAX));
    },
    [view],
  );
  const zoomByRef = useRef(zoomBy);
  zoomByRef.current = zoomBy;
  /** Track height around a point (the track under the mouse stays under it). */
  const trackAnchor = useRef<{ tracks: number; y: number } | null>(null);
  const trackZoom = (factor: number, y?: number) => {
    const v = view();
    const at = y ?? RULER_H + (v.height - RULER_H) / 2;
    trackAnchor.current = { tracks: (at - RULER_H + v.scrollTop) / v.trackH, y: at };
    setTrackH(trackHNow.current * factor);
  };
  const trackZoomRef = useRef(trackZoom);
  trackZoomRef.current = trackZoom;
  useLayoutEffect(() => {
    const el = scroller.current;
    const anchor = trackAnchor.current;
    trackAnchor.current = null;
    if (!el || !anchor) return;
    el.scrollTop = Math.max(0, anchor.tracks * trackH - (anchor.y - RULER_H));
  }, [trackH]);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      if (e.shiftKey) trackZoomRef.current(clamp(Math.exp(-e.deltaY * 0.002), 0.8, 1.25), e.clientY - rect.top);
      else zoomByRef.current(clamp(Math.exp(-e.deltaY * 0.002), 0.8, 1.25), Math.max(HEADER_W, e.clientX - rect.left));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);
  useLayoutEffect(() => {
    const el = scroller.current;
    const anchor = zoomAnchor.current;
    zoomAnchor.current = null;
    if (!el || !anchor) return;
    el.scrollLeft = Math.max(0, anchor.tick * view().px - (anchor.x - HEADER_W));
  }, [barPx, view]);

  // ---------- Overview bar (as the Piano Roll's): drag to scroll, drag its ends to zoom ----------
  const overview = useRef<HTMLDivElement>(null);
  const overviewMap = useRef<HTMLCanvasElement>(null);
  const overviewThumb = useRef<HTMLDivElement>(null);
  const overviewDrag = useRef<{ part: "body" | "start" | "end"; x: number; left: number; width: number; barPx: number; fixedTick: number } | null>(null);
  const overviewBox = (v: View) => {
    const track = overview.current?.clientWidth ?? 0;
    const content = contentBars(live.current.songTicks) * v.px * BAR_TICKS + 8;
    const visible = Math.max(1, v.width - HEADER_W);
    const width = Math.max(16, Math.min(1, visible / content) * track);
    const left = Math.min(track - width, (v.scrollLeft / content) * track);
    return { track, content, width, left: Math.max(0, left) };
  };
  const drawOverview = (v: View, p: Palette) => {
    const thumb = overviewThumb.current;
    const c = overviewMap.current;
    if (!thumb || !c) return;
    const box = overviewBox(v);
    thumb.style.transform = `translateX(${box.left}px)`;
    thumb.style.width = `${box.width}px`;
    const h = c.clientHeight;
    const dpr = window.devicePixelRatio || 1;
    if (c.width !== Math.round(box.track * dpr) || c.height !== Math.round(h * dpr)) {
      c.width = Math.round(box.track * dpr);
      c.height = Math.round(h * dpr);
    }
    const ctx = c.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, box.track, h);
    // A mini map: each clip as a bar on its track's row.
    const scale = box.track / (box.content - 8);
    ctx.fillStyle = p.n9!;
    for (const { clip } of live.current.clips) ctx.fillRect(clip.tick * v.px * scale, 1 + (clip.track / TRACK_COUNT) * (h - 2), Math.max(1, clip.len * v.px * scale), Math.max(1, (h - 2) / TRACK_COUNT));
  };
  const drawOverviewRef = useRef(drawOverview);
  drawOverviewRef.current = drawOverview;
  const onOverviewDown = (e: PointerEvent<HTMLDivElement>) => {
    const el = scroller.current;
    if (!el || e.button !== 0) return;
    e.preventDefault();
    const v = view();
    const box = overviewBox(v);
    const x = e.clientX - e.currentTarget.getBoundingClientRect().left;
    let part: "body" | "start" | "end" = "body";
    if (Math.abs(x - box.left) <= 6) part = "start";
    else if (Math.abs(x - (box.left + box.width)) <= 6) part = "end";
    else if (x < box.left || x > box.left + box.width) el.scrollLeft = (x / box.track) * box.content - (v.width - HEADER_W) / 2;
    e.currentTarget.setPointerCapture(e.pointerId);
    const now = view();
    overviewDrag.current = {
      part,
      x: e.clientX,
      left: el.scrollLeft,
      width: overviewBox(now).width,
      barPx: barPxNow.current,
      fixedTick: part === "start" ? tickOfX(now, now.width) : tickOfX(now, HEADER_W),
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
    // A narrower thumb shows less of the song: zoom in, keeping the other end where it was.
    const width = Math.max(16, d.width + (d.part === "end" ? dx : -dx));
    zoomAnchor.current = d.part === "start" ? { tick: d.fixedTick, x: v.width } : { tick: d.fixedTick, x: HEADER_W };
    setBarPx(clamp((d.barPx * d.width) / width, BAR_PX_MIN, BAR_PX_MAX));
  };

  // ---------- Playheads ----------
  usePlayheadFrame(SONG_ID, (tick) => {
    const el = playhead.current;
    if (!el) return;
    if (tick === null) {
      el.style.display = "none";
      return;
    }
    const x = xOfTick(view(), tick);
    el.style.display = x < HEADER_W ? "none" : "block";
    el.style.transform = `translateX(${x}px)`;
  });

  // ---------- Hit testing ----------
  const pointerPos = (e: { clientX: number; clientY: number }) => {
    const rect = scroller.current!.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };
  /** An automation clip's point under (x, y), by index; null if none. */
  const pointAt = (clip: Clip, x: number, y: number): number | null => {
    if (!isAutoClip(clip)) return null;
    const v = view();
    const cx = xOfTick(v, clip.tick);
    const area = autoArea(yOfTrack(v, clip.track) + 1, view().trackH - 3);
    let best: number | null = null;
    let bestD = AUTO_POINT_HIT_PX;
    clip.points.forEach((pt, i) => {
      if (pt.t > clip.len) return; // past a shortened clip's end: kept, not shown
      const d = Math.max(Math.abs(cx + pt.t * v.px - x), Math.abs(area.bottom - pt.v * (area.bottom - area.top) - y));
      if (d <= bestD) {
        best = i;
        bestD = d;
      }
    });
    return best;
  };
  /** The value (0–1) an automation clip's curve has at height y. */
  const autoValueAt = (clip: Clip, y: number) => {
    const area = autoArea(yOfTrack(view(), clip.track) + 1, view().trackH - 3);
    return clamp((area.bottom - y) / (area.bottom - area.top), 0, 1);
  };
  const clipAt = (x: number, y: number, stretching = false): ClipHit | null => {
    const v = view();
    const l = live.current;
    let nearby: ClipHit | null = null;
    let proximity = 6;
    for (let i = l.clips.length - 1; i >= 0; i--) {
      const { id, clip } = l.clips[i]!;
      const cx = xOfTick(v, clip.tick);
      const w = Math.max(3, clip.len * v.px);
      const cy = yOfTrack(v, clip.track);
      if (y < cy || y >= cy + v.trackH) continue;
      const inside = x >= cx && x <= cx + w;
      if (stretching && isAudioClip(clip)) {
        const left = Math.abs(x - cx);
        const right = Math.abs(x - cx - w);
        const dist = Math.min(left, right);
        const edge = right <= left;
        const hit: ClipHit = { id, clip, edge, part: edge ? "right" : "left" };
        if (inside && dist <= Math.min(12, w / 2)) return hit;
        if (!inside && dist < proximity) {
          nearby = hit;
          proximity = dist;
        }
      }
      if (!inside) continue;
      const grip = Math.min(RESIZE_PX, w / 3);
      let part: ClipPart = x >= cx + w - grip ? "right" : "body";
      const point = pointAt(clip, x, y);
      if (point !== null) return { id, clip, edge: false, part: "point", point };
      if (isAudioClip(clip)) {
        const top = y < cy + FADE_HANDLE_PX + 1;
        if (top && x < cx + FADE_HANDLE_PX) part = "fadeIn";
        else if (top && x > cx + w - FADE_HANDLE_PX) part = "fadeOut";
        else if (x <= cx + grip) part = "left";
        else if (part === "body" && y < cy + TITLE_H + 1) part = "title";
      } else if (isPatternClip(clip) && part === "body" && x <= cx + grip) part = "left";
      return { id, clip, edge: part === "right", part };
    }
    return nearby;
  };
  /** The time selection on the ruler (FL): song playback loops it. Local to this screen. */
  const timeSelection = useRef<readonly [number, number] | null>(null);
  const setTimeSel = (range: readonly [number, number] | null) => {
    timeSelection.current = range;
    props.onTimeSelection?.(range);
  };
  /** A ruler position on the snap (Alt: none). */
  const rulerTick = (x: number, fine: boolean) => clamp(fine ? Math.round(tickOfX(view(), x)) : snapRound(tickOfX(view(), x), live.current.snap), 0, SONG_MAX_TICKS);

  const tickAtX = (x: number, alt: boolean, round = false) => {
    const raw = tickOfX(view(), x);
    const t = alt ? Math.round(raw) : round ? snapRound(raw, live.current.snap) : snapDown(raw, live.current.snap);
    return clamp(t, 0, SONG_MAX_TICKS - 1);
  };

  const setHover = (x: number, y: number) => {
    const el = scroller.current;
    if (!el) return;
    const v = view();
    if (y < RULER_H && x >= HEADER_W) {
      el.dataset.hint = `Song playhead · ${positionLabel(Math.max(0, Math.floor(tickOfX(v, x))))}`;
      el.dataset.hintKeys = "click or drag to move the song playhead · switches to Song mode";
      el.style.cursor = "col-resize";
      return;
    }
    const track = trackOfY(v, y);
    if (x < HEADER_W) {
      el.dataset.hint = `${live.current.trackNames[track] ?? defaultTrackName(track)}${live.current.mutedTracks.has(track) ? " · muted" : ""}`;
      el.dataset.hintKeys = x < MUTE_HIT_W ? "click the light to mute or unmute on this screen" : "double-click to rename (shared)";
      el.style.cursor = x < MUTE_HIT_W ? "pointer" : "default";
      return;
    }
    const hit = clipAt(x, y, live.current.stretchMode);
    const holder = hit ? live.current.held.get(hit.id) : undefined;
    if (hit && holder) {
      el.dataset.hint = `${holder.presence.user.name} is moving this clip`;
      el.dataset.hintKeys = "it unlocks when they let go";
      el.style.cursor = "not-allowed";
      return;
    }
    if (hit && isAutoClip(hit.clip)) {
      const c = hit.clip;
      el.dataset.hint = `${props.autoLabel(c.auto)} · ${positionLabel(c.tick)}${hit.part === "point" ? ` · point ${hit.point! + 1} of ${c.points.length}` : ""}`;
      el.dataset.hintKeys =
        hit.part === "point"
          ? "drag to move the point · right-click to remove it"
          : hit.part === "right"
            ? "drag to resize"
            : "drag to move · double-click to add a point · right-click to delete";
      el.style.cursor = hit.part === "point" ? "grab" : hit.part === "right" ? "ew-resize" : "move";
      return;
    }
    if (hit && isAudioClip(hit.clip)) {
      const c = hit.clip;
      const info = live.current.sampleNames.get(c.sample);
      const secs = (c.len * live.current.msPerTick) / 1000;
      const state = statusText(sampleStore.status(c.sample));
      const channel = c.channel === undefined ? undefined : live.current.liveChannels.get(c.channel);
      el.dataset.hint = `${channel?.name ?? info?.name ?? "Sample"} · ${positionLabel(c.tick)} · ${secs.toFixed(2)} s${c.gain ? ` · ${gainLabel(c.gain)}` : ""}${state ? ` · ${state}` : ""}`;
      el.dataset.hintKeys = {
        fadeIn: "drag to fade in",
        fadeOut: "drag to fade out",
        left: live.current.stretchMode ? `drag to stretch from the start · ${audioStretchMode(c) === "stretch" ? "keeps pitch" : "resample"} · Alt: no snap` : "drag to trim the start · Shift+drag stretches · Alt: no snap",
        right: live.current.stretchMode ? `drag to stretch · ${audioStretchMode(c) === "stretch" ? "keeps pitch" : "resample"} · Alt: no snap` : "drag to trim the end · Shift+drag stretches · Alt: no snap",
        title: "drag up or down to change the gain · double-click for 0 dB",
        body: "click to pick · drag to move · Alt+drag slips the audio · right-click to delete · Shift+right-click for more",
        point: "",
      }[hit.part];
      el.style.cursor = hit.part === "left" || hit.part === "right" || hit.part === "fadeIn" || hit.part === "fadeOut" ? "ew-resize" : hit.part === "title" ? "ns-resize" : "move";
      toolHover(el, hit.part);
      return;
    }
    if (hit && isPatternClip(hit.clip)) {
      const p = live.current.byPattern.get(hit.clip.pattern);
      const bars = hit.clip.len / BAR_TICKS;
      el.dataset.hint = `${p?.name ?? "Pattern"}${p && p.deleted !== null ? " · in bin" : ""} · ${positionLabel(hit.clip.tick)} · ${Number.isInteger(bars) ? bars : bars.toFixed(2)} bar${bars === 1 ? "" : "s"}`;
      const startNote = hit.clip.start ? ` · starts at step ${Math.floor(hit.clip.start / STEP_TICKS) + 1}` : "";
      el.dataset.hint += startNote;
      el.dataset.hintKeys = hit.edge
        ? hit.clip.once
          ? "drag to resize · plays the pattern once · Alt: no snap"
          : "drag to resize · longer repeats the pattern (Shift+right-click: play once) · Alt: no snap"
        : hit.part === "left"
          ? "drag to trim the start · Alt: no snap"
          : "drag to move · Shift+drag copies · right-click to delete · double-click to open in the Piano Roll · Shift+right-click for more";
      el.style.cursor = hit.edge || hit.part === "left" ? "ew-resize" : "move";
      toolHover(el, hit.part);
      return;
    }
    const { placementSource, placementName, tool } = live.current;
    el.dataset.hint = `Track ${track + 1} · ${positionLabel(tickAtX(x, false))}`;
    el.dataset.hintKeys =
      tool === "select"
        ? "drag to select · right-drag to delete"
        : tool === "paint" && placementSource
          ? `drag right to paint copies of ${placementName} · Alt: no snap`
          : tool === "slice"
            ? "click a clip to cut it there · drag down to cut several tracks · Alt: no snap"
            : tool === "delete" || tool === "mute" || tool === "slip"
              ? `${{ delete: "click or drag over clips to delete them", mute: "click or drag over clips to mute or unmute them", slip: "drag a clip to slide what's inside it" }[tool]}`
              : placementSource
                ? `click to place ${placementName} · right-drag to delete · Ctrl+drag to select · Alt: no snap`
                : "select a clip to place it";
    el.style.cursor =
      tool === "draw" || tool === "paint" ? (placementSource ? toolCursor(tool) : "default") : toolCursor(tool);
  };
  /** Over a clip, the Delete, Mute, Slice and Slip tools show their own cursor and words. */
  const toolHover = (el: HTMLElement, part: ClipPart) => {
    const tool = live.current.tool;
    if (tool !== "delete" && tool !== "mute" && tool !== "slice" && tool !== "slip") return;
    if (part === "point" || part === "fadeIn" || part === "fadeOut") return;
    el.style.cursor = toolCursor(tool);
    el.dataset.hintKeys = { delete: "click to delete", mute: "click to mute or unmute", slice: "click to cut here · drag down to cut several tracks", slip: "drag to slide what's inside" }[tool];
  };

  // ---------- Pointer gestures ----------
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    const l = live.current;
    const { x, y } = pointerPos(e);
    if (x > e.currentTarget.clientWidth || y > e.currentTarget.clientHeight) return; // scrollbars
    section.current?.focus({ preventScroll: true });
    const v = view();
    if (e.button === 1) {
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      gesture.current = { kind: "pan", x: e.clientX, y: e.clientY, left: v.scrollLeft, top: v.scrollTop };
      return;
    }
    if (y < RULER_H) {
      if (e.button !== 0 || x < HEADER_W) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      // FL: drag along the ruler to select the bars to loop (Ctrl+drag too); a click moves the playhead.
      const tick = rulerTick(x, e.altKey);
      if (e.ctrlKey || e.metaKey) {
        gesture.current = { kind: "time", start: tick, end: tick };
        draw();
        return;
      }
      gesture.current = { kind: "seek", x0: x, tick };
      onSeek(clamp(Math.floor(tickOfX(v, x)), 0, l.songTicks - 1), false);
      return;
    }
    const track = trackOfY(v, y);
    if (track < 0 || track >= TRACK_COUNT) return;
    if (x < HEADER_W) {
      if (e.button === 0 && x < MUTE_HIT_W) props.onToggleTrackMute(track);
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    lastPointer.current = { clientX: e.clientX, clientY: e.clientY, altKey: e.altKey };
    edgeScroll();
    const hit = clipAt(x, y, e.button === 0 && (l.stretchMode || e.shiftKey));
    if (hit && l.held.has(hit.id)) return; // a partner is moving it
    // The Delete, Mute and Slice tools (left button; the right button still deletes).
    if (e.button === 0 && !e.ctrlKey && !e.metaKey && l.tool === "delete") {
      gesture.current = { kind: "erase", ids: new Set(hit ? [hit.id] : []) };
      draw();
      return;
    }
    if (e.button === 0 && !e.ctrlKey && !e.metaKey && l.tool === "mute") {
      gesture.current = { kind: "mute", ids: new Set(hit ? [hit.id] : []) };
      draw();
      return;
    }
    if (e.button === 0 && !e.ctrlKey && !e.metaKey && l.tool === "slice") {
      gesture.current = { kind: "slice", tick: tickAtX(x, e.altKey, true), y0: y, y1: y };
      draw();
      return;
    }
    // Right-click on an automation point removes it (a curve keeps at least one point).
    if (e.button === 2 && hit?.part === "point" && isAutoClip(hit.clip)) {
      const c = hit.clip;
      if (c.points.length > 1) commands.updateClips([{ id: hit.id, patch: { points: c.points.filter((_, i) => i !== hit.point) } }], "Remove a point from");
      return;
    }
    if (e.button === 0 && hit?.part === "point" && isAutoClip(hit.clip)) {
      presence?.setClipHold([hit.id]);
      const pt = hit.clip.points[hit.point!]!;
      gesture.current = { kind: "point", id: hit.id, index: hit.point!, t: pt.t, v: pt.v, moved: false };
      return;
    }
    // Shift+right-click on an audio clip opens its menu (on contextmenu, after the press).
    if (e.button === 2 && e.shiftKey && hit && (isAudioClip(hit.clip) || isPatternClip(hit.clip))) return;
    if (e.button === 2) {
      // A clip a partner is holding can't be erased (as the Piano Roll's notes): cross-check finding 6.
      gesture.current = { kind: "erase", ids: new Set(hit && !l.held.has(hit.id) ? [hit.id] : []) };
      draw();
      return;
    }
    if (e.button !== 0) return;
    if (e.ctrlKey || e.metaKey || (l.tool === "select" && !hit)) {
      if (!e.shiftKey) setSelected(new Set());
      gesture.current = { kind: "marquee", x0: x, y0: y, x1: x, y1: y, additive: e.shiftKey };
      return;
    }
    // Slip tool: slide what's inside the clip (pattern or audio); the clip stays put.
    if (l.tool === "slip" && hit && !isAutoClip(hit.clip)) {
      presence?.setClipHold([hit.id]);
      setSelected(new Set([hit.id]));
      gesture.current = { kind: "slip", ids: [hit.id], startTick: tickOfX(v, x), dTick: 0, moved: false, anchor: hit.id };
      return;
    }
    const tickRaw = tickOfX(v, x);
    if (hit && isAudioClip(hit.clip)) props.onPickAudio(hit.id, hit.clip);
    if (hit && isAudioClip(hit.clip) && (hit.part === "fadeIn" || hit.part === "fadeOut")) {
      presence?.setClipHold([hit.id]);
      gesture.current = { kind: "fade", id: hit.id, side: hit.part === "fadeIn" ? "in" : "out", startX: x, ms: hit.part === "fadeIn" ? hit.clip.fadeIn : hit.clip.fadeOut, moved: false };
      return;
    }
    if (hit && isAudioClip(hit.clip) && hit.part === "title") {
      presence?.setClipHold([hit.id]);
      gesture.current = { kind: "gain", id: hit.id, startY: y, startDb: hit.clip.gain, db: hit.clip.gain, moved: false };
      return;
    }
    if (hit) {
      if (isPatternClip(hit.clip)) props.onSelectPattern(hit.clip.pattern);
      let ids: string[];
      // On an audio clip's edge, Shift means stretch, not "add to the selection".
      const onEdge = hit.edge || hit.part === "left";
      if (e.shiftKey && !onEdge) {
        // Shift+drag copies the clips (FL); a Shift+click without moving adds or removes the clip
        // from the selection instead.
        ids = (l.selected.has(hit.id) ? [...l.selected] : [hit.id]).filter((id) => l.byId.has(id));
        gesture.current = { kind: "move", ids, startTick: tickRaw, startTrack: track, dTick: 0, dTrack: 0, moved: false, anchor: hit.id, clone: true, toggle: hit.id };
        return;
      } else if (e.shiftKey && !isAudioClip(hit.clip)) {
        ids = l.selected.has(hit.id) ? [...l.selected] : [hit.id];
        if (!l.selected.has(hit.id)) setSelected(new Set([hit.id]));
      } else if (l.selected.has(hit.id)) ids = [...l.selected];
      else {
        setSelected(new Set([hit.id]));
        ids = [hit.id];
      }
      ids = ids.filter((id) => !l.held.has(id));
      presence?.setClipHold(ids);
      const audio = isAudioClip(hit.clip);
      const stretch = audio && (e.shiftKey || l.stretchMode);
      gesture.current = hit.edge
        ? { kind: "resize", ids, startTick: tickRaw, dTick: 0, moved: false, anchor: hit.id, stretch }
        : hit.part === "left"
          ? { kind: "trim", ids: ids.filter((id) => { const c = l.byId.get(id); return c !== undefined && !isAutoClip(c); }), startTick: tickRaw, dTick: 0, moved: false, anchor: hit.id, stretch }
          : audio && e.altKey
            ? { kind: "slip", ids: [hit.id], startTick: tickRaw, dTick: 0, moved: false, anchor: hit.id }
            : { kind: "move", ids, startTick: tickRaw, startTrack: track, dTick: 0, dTrack: 0, moved: false, anchor: hit.id };
      return;
    }
    if (!l.placementSource || (l.tool !== "draw" && l.tool !== "paint")) return;
    const tick = tickAtX(x, e.altKey);
    const len = Math.min(l.placementSource.len, SONG_MAX_TICKS - tick);
    const clip = { ...l.placementSource, track, tick, len };
    gesture.current = l.tool === "paint" ? { kind: "paint", base: clip, clips: [clip] } : { kind: "place", clip, offset: tickRaw - tick };
    setSelected(new Set());
    draw();
  };

  /** While a gesture is past an edge of the tracks, scroll and replay the last pointer move. */
  const edgeScroll = () => {
    cancelAnimationFrame(edgeFrame.current);
    const step = () => {
      const g = gesture.current;
      const el = scroller.current;
      const p = lastPointer.current;
      if (!g || !el || !p || g.kind === "pan") return;
      const rect = el.getBoundingClientRect();
      const dx = edgeSpeed(p.clientX - rect.left - HEADER_W, el.clientWidth - HEADER_W, EDGE_MAX);
      const dy =
        g.kind === "seek" || g.kind === "resize" || g.kind === "paint" ? 0 : edgeSpeed(p.clientY - rect.top - RULER_H, el.clientHeight - RULER_H, EDGE_MAX);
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

  /** Shows partners where your clips are going while you drag. */
  const publishDrag = (g: Gesture) => {
    if (!presence) return;
    const l = live.current;
    if (g.kind === "place") presence.setClipDrag([dragClip("draft", g.clip)]);
    else if (g.kind === "paint") presence.setClipDrag(g.clips.map((c, i) => dragClip(`draft${i}`, c)));
    else if (isEdit(g) && g.moved)
      presence.setClipDrag(
        g.ids.flatMap((id) => {
          const c = l.byId.get(id);
          // Copies are new clips: the originals stay where they are on the partner's screen.
          return c ? [dragClip(g.kind === "move" && g.clone ? `draft-${id}` : id, apply(c, g))] : [];
        }),
      );
  };

  /** Partners see your pointer on the same tick and track, whatever their zoom. */
  const sendPointer = (x: number, y: number) => {
    if (!presence) return;
    if (x < HEADER_W || y < RULER_H) return presence.setPointer(null);
    const v = view();
    presence.setPointer({ panel: "arrangement", x: tickOfX(v, x), y: (y - RULER_H + v.scrollTop) / v.trackH, patternId: null, ch: null });
  };

  const onPointerMove = (e: PointerLike) => {
    const { x, y } = pointerPos(e);
    sendPointer(x, y);
    const g = gesture.current;
    if (!g) {
      setHover(x, y);
      return;
    }
    lastPointer.current = { clientX: e.clientX, clientY: e.clientY, altKey: e.altKey };
    const v = view();
    const l = live.current;
    const step = e.altKey ? 1 : l.snap;
    if (g.kind === "seek") {
      if (Math.abs(x - g.x0) > 4) {
        gesture.current = { kind: "time", start: g.tick, end: rulerTick(x, e.altKey) };
        draw();
        return;
      }
      onSeek(clamp(Math.floor(tickOfX(v, x)), 0, l.songTicks - 1), false);
      return;
    }
    if (g.kind === "time") {
      g.end = rulerTick(x, e.altKey);
      draw();
      return;
    }
    if (g.kind === "pan") {
      scroller.current!.scrollLeft = g.left - (e.clientX - g.x);
      scroller.current!.scrollTop = g.top - (e.clientY - g.y);
      return;
    }
    if (g.kind === "mute") {
      const hit = clipAt(x, y);
      if (hit && !g.ids.has(hit.id) && !live.current.held.has(hit.id)) {
        g.ids.add(hit.id);
        draw();
      }
      return;
    }
    if (g.kind === "slice") {
      g.y1 = clamp(y, RULER_H, v.height);
      draw();
      return;
    }
    if (g.kind === "paint") {
      // Copies end to end from where the press was, as far right as the pointer.
      const { base } = g;
      const count = Math.max(1, Math.floor((tickOfX(v, x) - base.tick) / base.len) + 1);
      const clips: Clip[] = [];
      for (let k = 0; k < count && base.tick + k * base.len + base.len <= SONG_MAX_TICKS && clips.length < 256; k++) clips.push({ ...base, tick: base.tick + k * base.len });
      if (clips.length !== g.clips.length) {
        g.clips = clips;
        publishDrag(g);
        draw();
      }
      return;
    }
    if (g.kind === "erase") {
      const hit = clipAt(x, y);
      if (hit && !g.ids.has(hit.id) && !live.current.held.has(hit.id)) {
        g.ids.add(hit.id);
        draw();
      }
      return;
    }
    if (g.kind === "marquee") {
      g.x1 = clamp(x, HEADER_W, v.width);
      g.y1 = clamp(y, RULER_H, v.height);
      draw();
      return;
    }
    if (g.kind === "fade") {
      const c = l.byId.get(g.id);
      if (!c || !isAudioClip(c)) return;
      const px = g.side === "in" ? x - g.startX : g.startX - x;
      const base = g.side === "in" ? c.fadeIn : c.fadeOut;
      const ms = clamp(Math.round(base + (px / v.px) * l.msPerTick), 0, Math.min(CLIP_FADE_MAX_MS, Math.round(c.len * l.msPerTick)));
      if (ms !== g.ms || !g.moved) {
        g.ms = ms;
        g.moved = true;
        draw();
      }
      return;
    }
    if (g.kind === "point") {
      const c = l.byId.get(g.id);
      if (!c || !isAutoClip(c)) return;
      // Between its neighbours, inside the clip; Alt for no snap.
      const lo = g.index > 0 ? c.points[g.index - 1]!.t : 0;
      const hi = Math.min(c.len, g.index < c.points.length - 1 ? c.points[g.index + 1]!.t : c.len);
      const raw = tickOfX(v, x) - c.tick;
      g.t = clamp(e.altKey ? Math.round(raw) : snapRound(raw, l.snap), lo, hi);
      g.v = Math.round(autoValueAt(c, y) * 1000) / 1000;
      g.moved = true;
      draw();
      return;
    }
    if (g.kind === "gain") {
      const db = clamp(Math.round((g.startDb + (g.startY - y) * DB_PER_PX) * 10) / 10, CLIP_GAIN_MIN, CLIP_GAIN_MAX);
      if (db !== g.db) {
        g.db = db;
        g.moved = true;
        const el = scroller.current;
        if (el) el.dataset.hint = `Gain ${gainLabel(db) || "0.0 dB"}`;
        draw();
      }
      return;
    }
    if (g.kind === "place") {
      const tick = clamp(snapRound(tickOfX(v, x) - g.offset, step), 0, SONG_MAX_TICKS - g.clip.len);
      const track = clamp(trackOfY(v, y), 0, TRACK_COUNT - 1);
      if (tick !== g.clip.tick || track !== g.clip.track) {
        g.clip = { ...g.clip, tick, track };
        publishDrag(g);
        draw();
      }
      return;
    }
    // The anchor clip's edge lands on the grid, as in FL: its start when moving or trimming, its
    // end when resizing. Slipping moves the audio inside the clip by whole snaps.
    const anchorClip = l.byId.get(g.anchor);
    const rawDelta = tickOfX(v, x) - g.startTick;
    let dTick =
      anchorClip && g.kind !== "slip"
        ? snapEdgeDelta(g.kind === "resize" ? anchorClip.tick + anchorClip.len : anchorClip.tick, rawDelta, step)
        : snapRound(rawDelta, step);
    let dTrack = g.kind === "move" ? trackOfY(v, y) - g.startTrack : 0;
    if (g.kind === "move") {
      // The selected clips stop at an edge together (no clips piling up on the last track).
      const moving = g.ids.flatMap((id) => {
        const c = l.byId.get(id);
        return c ? [c] : [];
      });
      dTick = groupLimit(dTick, moving.map((c) => c.tick), 0, SONG_MAX_TICKS - 1);
      dTrack = groupLimit(dTrack, moving.map((c) => c.track), 0, TRACK_COUNT - 1);
    }
    if (g.kind === "move" && dTick === g.dTick && dTrack === g.dTrack && g.moved) return;
    if (g.kind !== "move" && dTick === g.dTick && g.moved) return;
    if (!g.moved && dTick === 0 && dTrack === 0) return;
    g.moved = true;
    g.dTick = dTick;
    if (g.kind === "move") g.dTrack = dTrack;
    publishDrag(g);
    draw();
  };

  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    const g = gesture.current;
    gesture.current = null;
    lastPointer.current = null;
    cancelAnimationFrame(edgeFrame.current);
    presence?.release();
    const l = live.current;
    if (!g) return;
    if (g.kind === "seek") {
      const tick = clamp(Math.floor(tickOfX(view(), pointerPos(e).x)), 0, l.songTicks - 1);
      onSeek(tick, true);
      // A click outside the loop clears it (inside, it only moves the playhead).
      const range = timeSelection.current;
      if (range && (tick < range[0] || tick >= range[1])) setTimeSel(null);
      draw();
    } else if (g.kind === "time") {
      const start = Math.min(g.start, g.end);
      const end = Math.max(g.start, g.end);
      setTimeSel(end > start ? [start, end] : null);
      // FL: a time selection selects the clips that start inside it.
      setSelected(new Set(l.clips.filter(({ clip }) => clip.tick >= start && clip.tick < end).map(({ id }) => id)));
      draw();
    } else if (g.kind === "erase") {
      const ids = [...g.ids].filter((id) => !l.held.has(id));
      if (ids.length) commands.deleteClips(ids);
    } else if (g.kind === "mute") {
      const flips = [...g.ids].flatMap((id) => {
        const c = l.byId.get(id);
        return c && !l.held.has(id) ? [{ id, patch: { mute: !c.mute } }] : [];
      });
      if (flips.length) commands.updateClips(flips, flips.every((f) => f.patch.mute) ? "Mute" : flips.every((f) => !f.patch.mute) ? "Unmute" : "Mute or unmute");
    } else if (g.kind === "slice") {
      const v = view();
      const [a, b] = [trackOfY(v, Math.min(g.y0, g.y1)), trackOfY(v, Math.max(g.y0, g.y1))];
      const ids = l.clips
        .filter(({ id, clip }) => clip.track >= a && clip.track <= b && clip.tick < g.tick && clip.tick + clip.len > g.tick && !isAutoClip(clip) && !l.held.has(id))
        .map(({ id }) => id);
      if (ids.length) commands.cutClips(ids, g.tick, l.msPerTick);
    } else if (g.kind === "paint") {
      const ids = commands.addClips(g.clips, "Paint");
      if (ids.length) setSelected(new Set(ids));
    } else if (g.kind === "move" && g.clone) {
      if (g.moved) {
        const copies = g.ids.flatMap((id) => {
          const c = l.byId.get(id);
          return c ? [apply(c, g)] : [];
        });
        const made = commands.addClips(copies, "Copy");
        if (made.length) setSelected(new Set(made));
      } else if (g.toggle) {
        const next = new Set(l.selected);
        if (next.has(g.toggle)) next.delete(g.toggle);
        else next.add(g.toggle);
        setSelected(next);
      }
    } else if (g.kind === "place") {
      const ids = commands.addClips([g.clip], "Place");
      if (ids.length) setSelected(new Set(ids));
    } else if (g.kind === "marquee") {
      const v = view();
      const [x0, x1] = [Math.min(g.x0, g.x1), Math.max(g.x0, g.x1)];
      const [y0, y1] = [Math.min(g.y0, g.y1), Math.max(g.y0, g.y1)];
      const inside = l.clips
        .filter(({ clip }) => {
          const cx = xOfTick(v, clip.tick);
          const cy = yOfTrack(v, clip.track);
          return cx < x1 && cx + clip.len * v.px > x0 && cy < y1 && cy + view().trackH > y0;
        })
        .map((c) => c.id);
      setSelected((s) => new Set(g.additive ? [...s, ...inside] : inside));
    } else if (isEdit(g) && g.moved) {
      const changes: ClipPatch[] = g.ids.flatMap((id) => {
        const c = l.byId.get(id);
        if (!c) return [];
        const next = apply(c, g);
        return [{ id, patch: { tick: next.tick, track: next.track, len: next.len, ...(isAudioClip(next) ? { offset: next.offset, speed: next.speed ?? 1, stretchMode: next.stretchMode } : isPatternClip(next) ? { start: next.start ?? 0 } : {}) } }];
      });
      const stretched = (g.kind === "resize" || g.kind === "trim") && g.stretch;
      commands.updateClips(changes, stretched ? "Stretch" : { move: "Move", resize: "Resize", trim: "Trim", slip: "Slip" }[g.kind]);
    } else if (g.kind === "fade" && g.moved) {
      commands.updateClips([{ id: g.id, patch: g.side === "in" ? { fadeIn: g.ms } : { fadeOut: g.ms } }], g.side === "in" ? "Fade in" : "Fade out");
    } else if (g.kind === "point" && g.moved) {
      const c = l.byId.get(g.id);
      if (c && isAutoClip(c))
        commands.updateClips([{ id: g.id, patch: { points: c.points.map((pt, i) => (i === g.index ? { t: g.t, v: g.v } : pt)) } }], "Move a point of");
    } else if (g.kind === "gain" && g.moved) {
      commands.updateClips([{ id: g.id, patch: { gain: g.db } }], "Change gain of");
    }
    const { x, y } = pointerPos(e);
    setHover(x, y);
    draw();
  };

  const onDoubleClick = (e: MouseEvent<HTMLDivElement>) => {
    const { x, y } = pointerPos(e);
    const track = trackOfY(view(), y);
    if (x < HEADER_W && x >= MUTE_HIT_W && y >= RULER_H && track >= 0 && track < TRACK_COUNT) {
      setRenaming(track);
      return;
    }
    const hit = x >= HEADER_W && y >= RULER_H ? clipAt(x, y) : null;
    if (hit && isAutoClip(hit.clip) && hit.part !== "point") {
      // Double-click adds a point on the curve's line there.
      const c = hit.clip;
      const t = clamp(Math.round(tickOfX(view(), x)) - c.tick, 0, c.len);
      const points = [...c.points, { t, v: Math.round(autoValueAt(c, y) * 1000) / 1000 }].sort((a, b) => a.t - b.t);
      if (points.length <= 64) commands.updateClips([{ id: hit.id, patch: { points } }], "Add a point to");
      return;
    }
    if (hit && isAudioClip(hit.clip)) {
      if (hit.part === "title" && hit.clip.gain !== 0) commands.updateClips([{ id: hit.id, patch: { gain: 0 } }], "Reset gain of");
    } else if (hit && isPatternClip(hit.clip)) props.onOpenPattern(hit.clip.pattern);
  };

  /** A pattern dragged from the pattern list: a clip of it where it was dropped (FL). */
  const dropPattern = (e: ReactDragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDropping(false);
    const id = e.dataTransfer.getData(PATTERN_DRAG);
    const p = live.current.byPattern.get(id);
    if (!p || p.deleted !== null) return;
    const { x, y } = pointerPos(e);
    const track = clamp(trackOfY(view(), y), 0, TRACK_COUNT - 1);
    const tick = tickAtX(Math.max(HEADER_W, x), e.altKey);
    const made = commands.addClips([{ pattern: id, track, tick, len: Math.min(p.lengthSteps * STEP_TICKS, SONG_MAX_TICKS - tick) }], "Place");
    if (made.length) setSelected(new Set(made));
    props.onSelectPattern(id);
    section.current?.focus({ preventScroll: true });
  };

  /** Audio clips for dropped samples, one after another from where they were dropped. */
  const dropSamples = async (e: ReactDragEvent<HTMLDivElement>) => {
    if (!isSampleDrag(e.dataTransfer)) return;
    e.preventDefault();
    setDropping(false);
    const { x, y } = pointerPos(e);
    const v = view();
    const track = clamp(trackOfY(v, y), 0, TRACK_COUNT - 1);
    let tick = tickAtX(Math.max(HEADER_W, x), e.altKey);
    const list = await samplesFromDrop(e.dataTransfer);
    const l = live.current;
    const made: { sample: NewSample; placement: Omit<AudioClip, "sample" | "channel"> }[] = [];
    for (const s of list) {
      const len = clamp(Math.ceil(s.info.ms / l.msPerTick), 1, SONG_MAX_TICKS - tick);
      const clip = { sample: s.id, track, tick, len, offset: 0, gain: 0, fadeIn: 0, fadeOut: 0 };
      const sourceBpm = tempoFromName(s.info.name);
      const placement = sourceBpm ? { ...clip, ...fitAudioClip(clip, s.info.ms, sourceBpm, 60000 / (l.msPerTick * PPQ)) } : clip;
      made.push({ sample: s, placement });
      tick = Math.min(SONG_MAX_TICKS - 1, tick + placement.len);
    }
    const ids = commands.placeAudioClips(made);
    if (ids.length) setSelected(new Set(ids));
  };

  /** FL's Trim on an audio clip: start where the sound starts, end where it ends. */
  const trimSilence = (id: string) => {
    const l = live.current;
    const c = l.byId.get(id);
    if (!c || !isAudioClip(c)) return;
    const audio = sampleStore.get(c.sample);
    const peaks = sampleStore.peaks(c.sample);
    const bounds = audio && peaks ? silenceBounds(peaks, audio.length) : null;
    if (!audio || !bounds) return;
    const msOf = (frames: number) => (frames / audio.sampleRate) * 1000;
    const fileMsPerTick = l.msPerTick * clipSpeedAtTempo(c, props.bpm);
    const clipEndMs = c.offset + c.len * fileMsPerTick;
    const startMs = Math.max(c.offset, msOf(bounds.start));
    const endMs = Math.min(clipEndMs, msOf(bounds.end));
    if (endMs <= startMs) return;
    const tick = c.tick + Math.round((startMs - c.offset) / fileMsPerTick);
    const len = Math.max(1, Math.round((endMs - startMs) / fileMsPerTick));
    commands.updateClips([{ id, patch: { tick, len, offset: Math.round(startMs) } }], "Trim silence of");
  };

  // ---------- Keyboard ----------
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if ((e.target as HTMLElement).closest("input, select")) return;
    const l = live.current;
    const mod = e.ctrlKey || e.metaKey;
    const ids = [...l.selected].filter((id) => l.byId.has(id));
    if ((e.key === "Delete" || e.key === "Backspace") && ids.length) {
      e.preventDefault();
      // Clips a partner is holding stay (they'd lose their drag otherwise).
      commands.deleteClips(ids.filter((id) => !l.held.has(id)));
      setSelected(new Set());
    } else if (mod && e.key.toLowerCase() === "a") {
      e.preventDefault();
      setSelected(new Set(l.clips.map((c) => c.id)));
    } else if (!mod && e.shiftKey && !e.altKey && e.key.toLowerCase() === "i") {
      // FL: Shift+I inverts the selection.
      e.preventDefault();
      setSelected(new Set(l.clips.filter((c) => !l.selected.has(c.id)).map((c) => c.id)));
    } else if (!mod && e.shiftKey && !e.altKey && e.key.toLowerCase() === "c" && ids.length) {
      // FL: Shift+C selects every clip of the same pattern, sample or automation target.
      e.preventDefault();
      const source = (c: Clip) => (isPatternClip(c) ? `p:${c.pattern}` : isAudioClip(c) ? `s:${c.sample}` : `a:${c.auto}`);
      const sources = new Set(ids.map((id) => source(l.byId.get(id)!)));
      setSelected(new Set(l.clips.filter((c) => sources.has(source(c.clip))).map((c) => c.id)));
    } else if (e.shiftKey && !mod && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key) && ids.length) {
      // Shift+arrows move the selection: left and right by the snap (Alt: one tick), up and down a track.
      e.preventDefault();
      const moving = ids.filter((id) => !l.held.has(id)).map((id) => ({ id, clip: l.byId.get(id)! }));
      const step = e.altKey ? 1 : l.snap;
      const dTick = groupLimit(e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0, moving.map((m) => m.clip.tick), 0, SONG_MAX_TICKS - 1);
      const dTrack = groupLimit(e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0, moving.map((m) => m.clip.track), 0, TRACK_COUNT - 1);
      if (dTick || dTrack)
        commands.updateClips(
          moving.map(({ id, clip }) => ({ id, patch: { tick: clamp(clip.tick + dTick, 0, SONG_MAX_TICKS - clip.len), track: clip.track + dTrack } })),
          "Move",
        );
    } else if (mod && !e.shiftKey && e.key.toLowerCase() === "d") {
      // FL: Ctrl+D deselects (Ctrl+B duplicates).
      e.preventDefault();
      setSelected(new Set());
    } else if (mod && e.key.toLowerCase() === "b" && ids.length) {
      e.preventDefault();
      const sel = ids.map((id) => l.byId.get(id)!);
      const start = Math.min(...sel.map((c) => c.tick));
      const end = Math.max(...sel.map((c) => c.tick + c.len));
      const span = Math.max(l.snap, Math.ceil((end - start) / l.snap) * l.snap);
      const copies = sel.map((c) => ({ ...c, tick: c.tick + span })).filter((c) => c.tick + c.len <= SONG_MAX_TICKS);
      const made = commands.addClips(copies, "Duplicate");
      if (made.length) setSelected(new Set(made));
    } else if (mod && (e.key.toLowerCase() === "c" || e.key.toLowerCase() === "x") && ids.length) {
      e.preventDefault();
      const sel = ids.map((id) => l.byId.get(id)!);
      const start = Math.min(...sel.map((c) => c.tick));
      const end = Math.max(...sel.map((c) => c.tick + c.len));
      clipboard = { start, end, clips: sel.map((c) => ({ ...c, tick: c.tick - start })) };
      const cut = e.key.toLowerCase() === "x";
      if (cut) {
        commands.deleteClips(ids.filter((id) => !l.held.has(id)), "Cut");
        setSelected(new Set());
      }
      announce({ text: `${cut ? "Cut" : "Copied"} ${sel.length} clip${sel.length === 1 ? "" : "s"}` });
    } else if (mod && e.key.toLowerCase() === "v" && clipboard) {
      e.preventDefault();
      // At the song playhead if you've placed it; otherwise just after the copied clips (pasting
      // on top of them would look like nothing happened).
      const t = engine.transport;
      const span = Math.max(l.snap, Math.ceil((clipboard.end - clipboard.start) / l.snap) * l.snap);
      const at = t.song && t.state !== "stopped" ? snapDown(engine.positionTick() ?? 0, l.snap) : clipboard.start + span;
      const pasted = clipboard.clips.map((c) => ({ ...c, tick: at + c.tick })).filter((c) => c.tick + c.len <= SONG_MAX_TICKS);
      const made = commands.addClips(pasted, "Paste");
      if (made.length) setSelected(new Set(made));
    } else if (e.key === "Escape") {
      // Mid-drag, Escape cancels the drag (the clips stay where they were); otherwise it deselects
      // and clears the time selection (the loop).
      if (!cancelGesture()) {
        setSelected(new Set());
        if (timeSelection.current) {
          setTimeSel(null);
          draw();
        }
      }
    }
  };

  const contentWidth = HEADER_W + contentBars(songTicks) * barPx + 8;
  const songBars = songTicks / BAR_TICKS;

  return (
    <section className="panel arrangement" aria-label="Arrangement" ref={section} tabIndex={-1} onKeyDown={onKeyDown}>
      <div className="panel-head">
        <h2>Arrangement</h2>
        <span className="panel-sub num" {...hint(`Song · ${songBars} bar${songBars === 1 ? "" : "s"}`, "the song ends on the bar after the last clip, then starts again")}>
          {songBars} bar{songBars === 1 ? "" : "s"}
        </span>
        <label className="pianoroll-snap" {...hint(`Snap · ${SNAPS[snapIndex]!.label}`, "hold Alt while dragging to ignore snap")}>
          <select value={snapIndex} onChange={(e) => setSnapIndex(Number(e.target.value))} aria-label="Arrangement snap">
            {SNAPS.map((s, i) => (
              <option key={s.label} value={i}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        <div className="arrangement-tools" role="group" aria-label="Arrangement tools">
          {ARRANGEMENT_TOOLS.map((t) => (
            <ToolButton
              key={t.id}
              label={t.label}
              compact
              shortcutHint={t.key}
              glyph={t.glyph}
              active={props.tool === t.id}
              accent={TOOL_ACCENTS[t.id]}
              onClick={(e) => {
                props.onTool(t.id);
                if (e.detail > 0) section.current?.focus({ preventScroll: true });
              }}
              hintKeys={t.hint}
            />
          ))}
        </div>
        <ToolButton
          label="Stretch"
          glyph={<StretchGlyph />}
          compact
          active={stretchMode}
          onClick={(e) => {
            setStretchMode((on) => !on);
            if (e.detail > 0) section.current?.focus({ preventScroll: true });
          }}
          hintKeys="drag an audio clip's edge to stretch it · off: trims · Shift+drag stretches either way"
        />
        <span className="panel-spacer" />
        <WindowButtons win={props.win} shortcut="Alt+4" />
      </div>
      <div className="editor-viewbar" style={{ marginLeft: HEADER_W }}>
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
          <div className="pianoroll-zoom" role="group" aria-label="Track height">
            <button
              className="toolbtn"
              aria-label="Shorter tracks"
              disabled={trackH <= TRACK_H_MIN}
              onClick={() => trackZoom(1 / 1.2)}
              {...hint(`Track height ${trackH} px`, "Ctrl+Shift+wheel over the tracks changes it around the mouse")}
            >
              <ShorterRowsGlyph />
            </button>
            <button
              className="toolbtn"
              aria-label="Taller tracks"
              disabled={trackH >= TRACK_H_MAX}
              onClick={() => trackZoom(1.2)}
              {...hint(`Track height ${trackH} px`, "taller tracks: bigger clips to grab")}
            >
              <TallerRowsGlyph />
            </button>
          </div>
          <div className="pianoroll-zoom" role="group" aria-label="Arrangement zoom">
            <button
              className="toolbtn"
              aria-label="Zoom out"
              disabled={barPx <= BAR_PX_MIN}
              onClick={() => zoomBy(1 / 1.25)}
              {...hint("Zoom out", "Ctrl+wheel over the tracks zooms around the mouse")}
            >
              <ZoomOutGlyph />
            </button>
            <button
              className="toolbtn num"
              aria-label={`Zoom ${Math.round((barPx / BAR_PX_DEFAULT) * 100)}%, reset`}
              onClick={() => setBarPx(BAR_PX_DEFAULT)}
              {...hint(`Zoom ${Math.round((barPx / BAR_PX_DEFAULT) * 100)}%`, "click to reset")}
            >
              {Math.round((barPx / BAR_PX_DEFAULT) * 100)}%
            </button>
            <button
              className="toolbtn"
              aria-label="Zoom in"
              disabled={barPx >= BAR_PX_MAX}
              onClick={() => zoomBy(1.25)}
              {...hint("Zoom in", "Ctrl+wheel over the tracks zooms around the mouse")}
            >
              <ZoomInGlyph />
            </button>
          </div>
      </div>
      <div className="arrangement-body">
        <canvas ref={canvas} className="arrangement-canvas" aria-hidden="true" />
        <div ref={playhead} className="arrangement-playhead" style={{ display: "none" }} />
        <div
          ref={scroller}
          className="arrangement-scroller"
          role="application"
          aria-label={`Arrangement, ${clips.length} clip${clips.length === 1 ? "" : "s"}`}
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
          onPointerLeave={() => presence?.setPointer(null)}
          onPointerUp={(e) => {
            if (gesture.current && e.pointerId !== gesturePointer.current) return;
            gesturePointer.current = null;
            onPointerUp(e);
          }}
          onPointerCancel={() => cancelGesture()}
          onDoubleClick={onDoubleClick}
          onContextMenu={(e) => {
            e.preventDefault();
            if (!e.shiftKey) return;
            const { x, y } = pointerPos(e);
            const hit = clipAt(x, y);
            // Shift+right-click: Cut here, Trim silence, Mute, Reset gain, Delete.
            if (hit && (isAudioClip(hit.clip) || isPatternClip(hit.clip))) setClipMenu({ x: e.clientX, y: e.clientY, id: hit.id, tick: tickAtX(x, e.altKey, true) });
          }}
          data-dropping={dropping || undefined}
          // Drop a sample (from the browser or the computer) onto a track: an audio clip there.
          onDragOver={(e) => {
            const pattern = e.dataTransfer.types.includes(PATTERN_DRAG);
            if (!pattern && !isSampleDrag(e.dataTransfer)) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "copy";
            setDropping(true);
          }}
          onDragLeave={() => setDropping(false)}
          onDrop={(e) => {
            if (e.dataTransfer.types.includes(PATTERN_DRAG)) dropPattern(e);
            else void dropSamples(e);
          }}
          onScroll={draw}
        >
          <div style={{ width: contentWidth, height: RULER_H + contentH(trackH) }} />
        </div>
        {clipRename && (
          <input
            className="arrangement-rename"
            aria-label="Pattern name"
            autoFocus
            defaultValue={clipRename.name}
            onFocus={(e) => e.currentTarget.select()}
            style={{ top: clipRename.top, left: clipRename.left, width: clipRename.width }}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
              else if (e.key === "Escape") {
                e.currentTarget.dataset.cancel = "1";
                e.currentTarget.blur();
              }
              e.stopPropagation();
            }}
            onBlur={(e) => {
              if (!e.currentTarget.dataset.cancel) commands.renamePattern(clipRename.pattern, e.currentTarget.value);
              setClipRename(null);
              section.current?.focus({ preventScroll: true });
            }}
          />
        )}
        {renaming !== null && (
          <input
            className="arrangement-rename"
            aria-label={`Name of track ${renaming + 1}`}
            autoFocus
            maxLength={TRACK_NAME_MAX}
            defaultValue={trackNames[renaming] ?? ""}
            placeholder={defaultTrackName(renaming)}
            style={{ top: yOfTrack(view(), renaming) + 8, left: MUTE_HIT_W - 2, width: HEADER_W - MUTE_HIT_W - 4 }}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
              else if (e.key === "Escape") {
                e.currentTarget.dataset.cancel = "1";
                e.currentTarget.blur();
              }
              e.stopPropagation();
            }}
            onBlur={(e) => {
              if (!e.currentTarget.dataset.cancel) commands.renameTrack(renaming, e.currentTarget.value);
              setRenaming(null);
              section.current?.focus({ preventScroll: true });
            }}
          />
        )}
      </div>
      {clipMenu &&
        (() => {
          const c = byId.get(clipMenu.id);
          if (c && isPatternClip(c))
            return (
              <Menu
                x={clipMenu.x}
                y={clipMenu.y}
                onClose={() => setClipMenu(null)}
                items={[
                  {
                    label: "Cut here",
                    disabled: !(clipMenu.tick > c.tick && clipMenu.tick < c.tick + c.len) || held.has(clipMenu.id),
                    run: () => void commands.cutClip(clipMenu.id, clipMenu.tick, msPerTick),
                  },
                  {
                    label: "Make unique",
                    disabled: held.has(clipMenu.id),
                    run: () => {
                      const ids = selected.has(clipMenu.id) ? [...selected] : [clipMenu.id];
                      const made = commands.makeUnique(ids.filter((id) => !held.has(id)));
                      if (made[0]) props.onSelectPattern(made[0]);
                    },
                  },
                  {
                    label: "Rename pattern",
                    run: () => {
                      const v = view();
                      const p = byPattern.get(c.pattern);
                      setClipRename({
                        pattern: c.pattern,
                        name: p?.name ?? "",
                        left: clamp(xOfTick(v, c.tick), HEADER_W, v.width - 120),
                        top: yOfTrack(v, c.track) + 1,
                        width: clamp(c.len * v.px, 120, 260),
                      });
                    },
                  },
                  { label: "Colour", run: () => setColorFor({ pattern: c.pattern, x: clipMenu.x, y: clipMenu.y }) },
                  {
                    label: c.once ? "Repeat the pattern" : "Play the pattern once",
                    run: () => commands.updateClips([{ id: clipMenu.id, patch: { once: !c.once } }], c.once ? "Repeat" : "Play once:"),
                  },
                  { label: c.mute ? "Unmute" : "Mute", run: () => commands.updateClips([{ id: clipMenu.id, patch: { mute: !c.mute } }], c.mute ? "Unmute" : "Mute") },
                  { label: "Delete", disabled: live.current.held.has(clipMenu.id), run: () => commands.deleteClips([clipMenu.id]) },
                ]}
              />
            );
          if (!c || !isAudioClip(c)) return null;
          const inside = clipMenu.tick > c.tick && clipMenu.tick < c.tick + c.len;
          return (
            <Menu
              x={clipMenu.x}
              y={clipMenu.y}
              onClose={() => setClipMenu(null)}
              items={[
                { label: "Cut here", disabled: !inside, run: () => void commands.cutClip(clipMenu.id, clipMenu.tick, msPerTick) },
                { label: "Fit to tempo…", disabled: !sampleNames.has(c.sample) || held.has(clipMenu.id), run: () => setTempoClip(clipMenu.id) },
                {
                  label: audioStretchMode(c) === "stretch" ? "Use Resample" : "Use Stretch",
                  disabled: held.has(clipMenu.id),
                  run: () => commands.updateClips([{
                    id: clipMenu.id,
                    patch: { stretchMode: audioStretchMode(c) === "stretch" ? "resample" : "stretch" },
                  }], "Change stretch mode of"),
                },
                { label: "Trim silence", disabled: !sampleStore.peaks(c.sample), run: () => trimSilence(clipMenu.id) },
                { label: c.mute ? "Unmute" : "Mute", run: () => commands.updateClips([{ id: clipMenu.id, patch: { mute: !c.mute } }], c.mute ? "Unmute" : "Mute") },
                { label: "Reset gain", disabled: c.gain === 0, run: () => commands.updateClips([{ id: clipMenu.id, patch: { gain: 0 } }], "Reset gain of") },
                { label: "Delete", disabled: live.current.held.has(clipMenu.id), run: () => commands.deleteClips([clipMenu.id]) },
              ]}
            />
          );
        })()}
      {colorFor && (
        <ColorPicker
          x={colorFor.x}
          y={colorFor.y}
          label={`${byPattern.get(colorFor.pattern)?.name ?? "Pattern"} colour`}
          value={byPattern.get(colorFor.pattern)?.color ?? null}
          onPick={(color) => commands.setPatternColor(colorFor.pattern, color)}
          onClose={() => {
            setColorFor(null);
            section.current?.focus({ preventScroll: true });
          }}
        />
      )}
      {tempoClip && (() => {
        const clip = byId.get(tempoClip);
        if (!clip || !isAudioClip(clip)) return null;
        const sample = sampleNames.get(clip.sample);
        if (!sample) return null;
        const named = tempoFromName(sample.name);
        return <ClipTempoDialog
          key={tempoClip}
          name={sample.name}
          initialBpm={named ?? estimateTempo(sample.ms, props.bpm)}
          estimated={named === undefined}
          projectBpm={props.bpm}
          onClose={() => setTempoClip(null)}
          onFit={(sourceBpm) => {
            if (!live.current.held.has(tempoClip)) commands.updateClips([{
              id: tempoClip,
              patch: fitAudioClip(clip, sample.ms, sourceBpm, props.bpm),
            }], "Fit to tempo");
            setTempoClip(null);
          }}
        />;
      })()}
    </section>
  );
}
