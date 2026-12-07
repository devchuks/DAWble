/**
 * The v1 screen (docs/09-ui-design.md §3): top bar, pattern list, Sequencer above Piano Roll in a
 * resizable split, hint bar. Selection, tool, mute/solo and layout are local to this browser and
 * never shared.
 */
import { panelOf } from "../collab/where";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type PointerEvent,
} from "react";
import { SCHEMA_VERSION, STEP_TICKS, isAudioClip, type AudioClip, type ChannelIndex, type ChannelSettings, isPatternClip, BAR_TICKS } from "../../shared/schema";
import { patternProgram, songProgram, SONG_ID, windowProgram, type Program } from "../audio/program";
import { LIMIT_EVENT, LOCAL_SAVE_FAILED, localSavingOff, type Project } from "../collab/connect";
import { setBackupHandler } from "./Recovery";
import { isProjectFile, openProjectFile, PROJECT_FILE_ACCEPT } from "../io/openProjectFile";
import type { Identity } from "../collab/identity";
import { usePeers } from "../collab/presence";
import { useTransportControls, type PlayMode } from "./together";
import { serverNow } from "../collab/clock";
import { InvitePopup } from "./InvitePopup";
import { BackupsDialog, roomBackups } from "./BackupsDialog";
import { notePeople, noteProjectName, touchRecent } from "../collab/recent";
import { colorName } from "../../shared/presence";
import { inviteLink } from "../collab/session";
import { IdentityDialog } from "./IdentityDialog";
import { useProject } from "../collab/store";
import { channelById, liveChannels } from "../../shared/doc";
import { engine } from "../audio/engine";
import { download } from "../audio/wav";
import { HintBar } from "../ui/HintBar";
import { announce } from "../ui/hint";
import { ConnectionStatus } from "../ui/StatusControls";
import { TopBar, PANEL_LABELS, type PanelName } from "./TopBar";
import { Arrangement, type ArrangementTool } from "./arrangement/Arrangement";
import { TRACK_H, TRACK_HEIGHT_KEY } from "./arrangement/geometry";
import { ROW_H, ROW_H_KEY } from "./pianoroll/geometry";
import { PanelSlot, clampRect, visibleFloatRect, type FloatRect, type WindowControls } from "./PanelSlot";
import { PatternPanel } from "./PatternPanel";
import { NAME_WIDTH_DEFAULT, NAME_WIDTH_KEY, SequencerPanel } from "./SequencerPanel";
import type { ChannelPatch } from "./ChannelSettingsPopup";
import { SoundBrowser } from "./SoundBrowser";
import { Menu } from "../ui/Menu";
import { Tooltips } from "../ui/Tooltip";
import { automationLabel } from "./automationLabel";
import { backupZip, fileName, midiToTracks, programToMidi, RESTORED_KEY, stemsZipStream } from "../io/project";
import { ExportDialog, type ExportSettings } from "./ExportDialog";
import { MixerPanel } from "./MixerPanel";
import { roomFiles, samples } from "../samples/browser";

/** How often a sample that hasn't arrived yet is tried again. */
const SAMPLE_RETRY_MS = 5000;

import { PianoRoll, type Tool } from "./pianoroll/PianoRoll";
import { useTransport } from "./playback";
import { contentHash, useSyncCode } from "./syncCode";
import "./studio.css";

type Maximised = null | PanelName;
type Views = Readonly<Record<PanelName, boolean>>;

/** Panels top to bottom. Each shown panel but the last has a height; the last fills the rest. */
const PANEL_ORDER: readonly PanelName[] = ["arrangement", "sequencer", "piano", "mixer"];
const FLOAT_SIZES = {
  arrangement: { w: 1080, h: 530 },
  sequencer: { w: 760, h: 230 },
  piano: { w: 1000, h: 550 },
  mixer: { w: 1120, h: 590 },
};
/** Docked heights (the Mixer's when it sits under the Piano Roll); remembered per browser. */
/** Docked heights; the Sequencer's 0 means "fit its rows" (FL's Channel rack sizes to its channels). */
const DEFAULT_HEIGHTS = { arrangement: 200, sequencer: 0, mixer: 360 } as const;
const HEIGHT_KEYS = {
  arrangement: "dawble:layout:arrangementHeight",
  sequencer: "dawble:layout:sequencerHeight",
  mixer: "dawble:layout:mixerHeight",
} as const;
const VIEWS_KEY = "dawble:layout:panels";
const FLOAT_KEY = "dawble:layout:floating";
const PATTERNS_KEY = "dawble:layout:patternsCollapsed";
const BROWSER_KEY = "dawble:layout:browserCollapsed";
type Floating = Readonly<Record<PanelName, FloatRect | null>>;
const NO_FLOATING: Floating = { arrangement: null, sequencer: null, piano: null, mixer: null };

const isRect = (r: unknown): r is FloatRect =>
  typeof r === "object" &&
  r !== null &&
  ["x", "y", "w", "h"].every((k) => Number.isFinite((r as Record<string, unknown>)[k]));
const readFloating = (): Floating => {
  try {
    const v = JSON.parse(localStorage.getItem(FLOAT_KEY) ?? "null") as Partial<Record<PanelName, unknown>> | null;
    if (!v) return NO_FLOATING;
    const pick = (p: PanelName) => (isRect(v[p]) ? v[p] as FloatRect : null);
    return { arrangement: pick("arrangement"), sequencer: pick("sequencer"), piano: pick("piano"), mixer: pick("mixer") };
  } catch {
    return NO_FLOATING;
  }
};
/** The Mixer starts hidden (F9 or its top-bar button shows it, as in FL). */
const DEFAULT_VIEWS: Views = { arrangement: true, sequencer: true, piano: true, mixer: false };

const readHeight = (panel: keyof typeof DEFAULT_HEIGHTS) => {
  try {
    const v = Number(localStorage.getItem(HEIGHT_KEYS[panel]));
    return Number.isFinite(v) && v > 0 ? v : DEFAULT_HEIGHTS[panel];
  } catch {
    return DEFAULT_HEIGHTS[panel];
  }
};
const readViews = (): Views => {
  try {
    const v = JSON.parse(localStorage.getItem(VIEWS_KEY) ?? "null") as Partial<Record<PanelName, unknown>> | null;
    if (!v) return DEFAULT_VIEWS;
    const out = { arrangement: v.arrangement !== false, sequencer: v.sequencer !== false, piano: v.piano !== false, mixer: v.mixer === true };
    return out;
  } catch {
    return DEFAULT_VIEWS;
  }
};
/** Layout is per browser; if storage is unavailable it just isn't remembered. */
const remember = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage unavailable */
  }
};

/**
 * Copy for plain-http pages (a dev server opened by LAN address), where navigator.clipboard
 * doesn't exist. execCommand is deprecated but still the only copy those pages have.
 */
function copyWithSelection(text: string): boolean {
  const field = document.createElement("textarea");
  field.value = text;
  field.setAttribute("readonly", "");
  field.style.position = "fixed";
  field.style.opacity = "0";
  document.body.append(field);
  field.select();
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    field.remove();
  }
}

interface StudioProps {
  project: Project;
  /** Set for shared projects. */
  identity?: Identity;
  onIdentity?: (identity: Identity) => void;
  /** The play mode it opens in (the demo opens in Song mode). */
  startMode?: PlayMode;
}

const noSubscribe = () => () => {};

/** FL's tool keys (Slip only in the Arrangement). */
const TOOL_KEYS: Readonly<Record<string, ArrangementTool>> = { p: "draw", b: "paint", d: "delete", t: "mute", c: "slice", e: "select", s: "slip" };

export function Studio({ project, identity, onIdentity, startMode = "pattern" }: StudioProps) {
  const { store, commands, undo, room } = project;
  const peers = usePeers(room?.presence);
  // Your colour as published: your choice, unless a partner already had it (src/collab/presence.ts).
  const shownIdentity = identity && room ? { ...identity, color: room.presence.self.user.color } : identity;
  useEffect(() => {
    if (!room) return;
    room.presence.onColorTaken = (by, now) =>
      announce({ text: `${by} already uses ${colorName(identity?.color ?? "")}. You are ${colorName(now)} in this project until it is free.` });
    return () => {
      room.presence.onColorTaken = null;
    };
  }, [room, identity?.color]);
  const connection = useSyncExternalStore(
    room?.connection.subscribe ?? noSubscribe,
    room?.connection.get ?? (() => "local" as const),
  );
  const [following, setFollowing] = useState<number | null>(null);
  const [editingIdentity, setEditingIdentity] = useState(false);
  const localDeletes = useRef(new Set<string>());
  const snapshot = useProject(store);
  const live = snapshot.patterns.filter((p) => p.deleted === null);
  const [selectedId, setSelectedIdRaw] = useState<string | null>(live[0]?.id ?? null);
  const [pickedAudio, setPickedAudio] = useState<{ id: string; clip: AudioClip } | null>(null);
  const pattern = live.find((p) => p.id === selectedId) ?? live[0];
  const patternNumber = pattern ? live.indexOf(pattern) + 1 : 0;
  const [channel, setChannelRaw] = useState<ChannelIndex>(4);
  // Choosing a pattern or channel yourself ends Follow.
  const setSelectedId = useCallback((id: string | null) => {
    setFollowing(null);
    setSelectedIdRaw(id);
    setPickedAudio(null);
  }, []);
  const setChannel = useCallback((ch: ChannelIndex) => {
    setFollowing(null);
    setChannelRaw(ch);
  }, []);
  const [tool, setTool] = useState<Tool>("draw");
  /** The Arrangement's own tool (FL keeps one per window). */
  const [arrTool, setArrTool] = useState<ArrangementTool>("draw");
  const [muted, setMuted] = useState<ReadonlySet<number>>(new Set());
  const [solo, setSolo] = useState<number | null>(null);
  const [maximised, setMaximised] = useState<Maximised>(null);
  const [heights, setHeights] = useState(() => ({
    arrangement: readHeight("arrangement"),
    sequencer: readHeight("sequencer"),
    mixer: readHeight("mixer"),
  }));
  const [views, setViews] = useState<Views>(readViews);
  const [layoutRevision, setLayoutRevision] = useState(0);
  const toggleView = useCallback((panel: PanelName) => {
    setViews((v) => {
      // Every panel can be closed, the last one too (as in FL); the top-bar buttons open them again.
      const next = { ...v, [panel]: !v[panel] };
      remember(VIEWS_KEY, JSON.stringify(next));
      return next;
    });
    setMaximised(null);
  }, []);
  // Floating windows: where each one is (null = docked) and which is in front (last).
  const [floating, setFloatingRaw] = useState<Floating>(readFloating);
  const [front, setFront] = useState<readonly PanelName[]>(["arrangement", "sequencer", "piano", "mixer"]);
  const setFloating = useCallback((next: (f: Floating) => Floating, save: boolean) => {
    setFloatingRaw((f) => {
      const n = next(f);
      if (save) remember(FLOAT_KEY, JSON.stringify(n));
      return n;
    });
  }, []);
  const bringToFront = useCallback(
    (panel: PanelName) => setFront((order) => (order[order.length - 1] === panel ? order : [...order.filter((p) => p !== panel), panel])),
    [],
  );
  const openChannelPianoRoll = useCallback((ch: ChannelIndex) => {
    setChannel(ch);
    setViews((v) => {
      if (v.piano) return v;
      const next = { ...v, piano: true };
      remember(VIEWS_KEY, JSON.stringify(next));
      return next;
    });
    if (!floating.piano) setMaximised((panel) => panel === "piano" ? panel : null);
    bringToFront("piano");
  }, [setChannel, floating.piano, bringToFront]);
  const toggleFloat = useCallback(
    (panel: PanelName) => {
      setViews((v) => (v[panel] ? v : { ...v, [panel]: true }));
      setMaximised((m) => (m === panel ? null : m));
      setFloating((f) => {
        if (f[panel]) return { ...f, [panel]: null };
        // Centre new windows in the workspace and leave part of the dock visible where it fits.
        const i = PANEL_ORDER.indexOf(panel);
        const bounds = workspace.current?.getBoundingClientRect();
        const vw = bounds?.width ?? window.innerWidth;
        const vh = bounds?.height ?? window.innerHeight;
        let w = Math.min(FLOAT_SIZES[panel].w, vw * 0.92);
        let h = Math.min(FLOAT_SIZES[panel].h, vh * 0.82);
        if (panel === "mixer") {
          w = Math.min(w, vw * 0.75);
          h = Math.min(h, vh * 0.74);
        }
        // The Sequencer's window takes the size of its channels and steps (FL's Channel rack).
        if (panel === "sequencer") {
          const rows = document.querySelector<HTMLElement>(".panel.sequencer .sequencer-rows");
          const head = document.querySelector<HTMLElement>(".panel.sequencer .panel-head");
          if (rows && head) {
            const content = rows.firstElementChild?.parentElement;
            w = Math.min(vw, Math.max(420, [...(content?.children ?? [])].reduce((m, c) => Math.max(m, (c as HTMLElement).scrollWidth), 0) + 40));
            h = Math.min(vh, head.offsetHeight + rows.scrollHeight + 4);
          }
        }
        const start = panel === "mixer"
          ? { x: vw - w, y: vh - h }
          : { x: (vw - w) / 2 + i * 16, y: (vh - h) / 3 + i * 16 };
        const rect = clampRect({ ...start, w, h }, vw, vh);
        return { ...f, [panel]: { ...rect, y: (bounds?.top ?? 0) + rect.y } };
      }, true);
      bringToFront(panel);
    },
    [setFloating, bringToFront],
  );
  /**
   * A top-bar panel button (and F9), as window buttons work (FL's too): a closed panel opens on
   * top; one that is open but behind another, or hidden by a maximised one, comes to the top; only
   * the panel already on top closes.
   */
  const raiseOrToggle = useCallback(
    (panel: PanelName) => {
      const onScreen = (p: PanelName) => views[p] && (floating[p] !== null || maximised === null || maximised === p);
      const top = front.filter(onScreen).at(-1);
      if (!views[panel]) {
        toggleView(panel);
        bringToFront(panel);
      } else if (!onScreen(panel)) {
        setMaximised(null);
        bringToFront(panel);
      } else if (top !== panel) bringToFront(panel);
      else toggleView(panel);
    },
    [views, floating, maximised, front, toggleView, bringToFront],
  );
  const toggleMaximise = useCallback(
    (panel: PanelName) => {
      setViews((v) => (v[panel] ? v : { ...v, [panel]: true }));
      // A floating window maximises in place (it fills the editor area) and restores to where it was.
      setMaximised((m) => (m === panel ? null : panel));
      bringToFront(panel);
    },
    [bringToFront],
  );
  // Clamp the displayed rect on resize without overwriting the user's saved window geometry.
  const workspace = useRef<HTMLDivElement>(null);
  const [workspaceBounds, setWorkspaceBounds] = useState(() => ({ top: 0, width: window.innerWidth, height: window.innerHeight }));
  useEffect(() => {
    const el = workspace.current;
    if (!el) return;
    const observer = new ResizeObserver(() => {
      const { top, width, height } = el.getBoundingClientRect();
      setWorkspaceBounds({ top, width, height });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const [patternsCollapsed, setPatternsCollapsed] = useState(() => {
    try {
      return localStorage.getItem(PATTERNS_KEY) === "1";
    } catch {
      return false;
    }
  });
  const collapsePatterns = useCallback((collapsed: boolean) => {
    setPatternsCollapsed(collapsed);
    remember(PATTERNS_KEY, collapsed ? "1" : "0");
  }, []);
  const [browserCollapsed, setBrowserCollapsed] = useState(() => {
    try {
      return localStorage.getItem(BROWSER_KEY) === "1";
    } catch {
      return false;
    }
  });
  const collapseBrowser = useCallback((collapsed: boolean) => {
    setBrowserCollapsed(collapsed);
    remember(BROWSER_KEY, collapsed ? "1" : "0");
  }, []);
  const resetLayout = () => {
    setViews(DEFAULT_VIEWS);
    remember(VIEWS_KEY, JSON.stringify(DEFAULT_VIEWS));
    setFloating(() => NO_FLOATING, true);
    setFront(PANEL_ORDER);
    setMaximised(null);
    setHeights(DEFAULT_HEIGHTS);
    for (const panel of Object.keys(HEIGHT_KEYS) as (keyof typeof HEIGHT_KEYS)[]) {
      remember(HEIGHT_KEYS[panel], String(DEFAULT_HEIGHTS[panel]));
    }
    collapseBrowser(false);
    collapsePatterns(false);
    remember(TRACK_HEIGHT_KEY, String(TRACK_H));
    remember(ROW_H_KEY, String(ROW_H));
    remember(NAME_WIDTH_KEY, String(NAME_WIDTH_DEFAULT));
    setLayoutRevision((revision) => revision + 1);
  };
  const [exporting, setExporting] = useState(false);
  const lastAudioProblem = useRef<string | null>(null);
  const transport = useTransport();
  // Audio device problems (finding 31): a phone call, unplugged headphones, another app.
  useEffect(
    () =>
      engine.onChange(() => {
        const problem = engine.audioProblem;
        if (problem === lastAudioProblem.current) return;
        lastAudioProblem.current = problem;
        if (problem === "interrupted") announce({ text: "Audio interrupted by the device or another app. Playback continues when it's back" });
        else if (problem === "unavailable") announce({ text: "The audio device isn't available. Check the output device, then press Play" });
        else if (problem === "lowRate")
          announce({ text: `The audio device runs at ${Math.round(engine.sampleRate / 100) / 10} kHz, below 44.1 kHz: a headset in call mode sounds dull. Choose another output device` });
        else announce({ text: "Audio is back" });
      }),
    [],
  );
  const syncCode = useSyncCode(snapshot);

  // Pattern mode plays the selected pattern; Song mode plays the Arrangement (FL's PAT/SONG).
  const [mode, setMode] = useState<PlayMode>(startMode);
  const [mutedTracks, setMutedTracks] = useState<ReadonlySet<number>>(new Set());
  // Swing: the shared value, or the knob's local preview while it turns (heard straight away).
  const [swingPreview, setSwingPreview] = useState<number | null>(null);
  const swing = swingPreview ?? snapshot.swing;
  const song = useMemo(
    () => songProgram(snapshot.clips, snapshot.patterns, mutedTracks, swing),
    [snapshot.clips, snapshot.patterns, mutedTracks, swing],
  );
  const songRef = useRef(song);
  songRef.current = song;
  const getSong = useCallback(() => songRef.current, []);
  /**
   * The loop: a time selection on an editor's ruler (FL Studio). While it's set, playback of that
   * pattern (Piano Roll) or of the song (Arrangement) repeats just that range. Local to this screen.
   */
  /** The Backups window (shared projects): the room's backup API while it's open. */
  const [backupsOpen, setBackupsOpen] = useState(false);
  const backupApi = useMemo(() => (room ? roomBackups(room.roomId, room.token) : null), [room]);
  const [loopRange, setLoopRange] = useState<{ kind: "pattern" | "song"; id: string; start: number; end: number } | null>(null);
  /** A program as it plays: inside the loop range when one is set for it. */
  const withLoop = useCallback(
    (p: Program) => (loopRange && loopRange.kind === p.kind && loopRange.id === p.id ? windowProgram(p, loopRange.start, loopRange.end) : p),
    [loopRange],
  );
  const fullProgram = mode === "song" ? song : pattern ? patternProgram(pattern, swing) : undefined;
  const program = fullProgram && withLoop(fullProgram);
  // Where the selected pattern sits in the song, so its editors' playheads follow Song mode.
  const placement = useMemo(
    () =>
      pattern
        ? {
            clips: snapshot.clips
              .filter((c) => isPatternClip(c.clip) && c.clip.pattern === pattern.id && !c.clip.mute && !mutedTracks.has(c.clip.track))
              .map((c) => c.clip),
            loopTicks: pattern.lengthSteps * STEP_TICKS,
          }
        : undefined,
    [snapshot.clips, pattern, mutedTracks],
  );

  // A knob being dragged previews its value here before the one shared edit on release.
  const [channelPreview, setChannelPreview] = useState<{ ch: ChannelIndex; patch: ChannelPatch } | null>(null);
  const channels = useMemo(
    () =>
      channelPreview
        ? snapshot.channels.map((c) => (c.ch === channelPreview.ch ? { ...c, ...channelPreview.patch } : c))
        : snapshot.channels,
    [snapshot.channels, channelPreview],
  );

  const onChannelPreview = useCallback(
    (ch: ChannelIndex, patch: ChannelPatch | null) => setChannelPreview(patch ? { ch, patch } : null),
    [],
  );
  // Deleting a channel is undoable and restorable: say so, with Restore right there.
  const deleteChannel = useCallback(
    (ch: ChannelIndex) => {
      const info = channelById(store.get().channels, ch);
      const name = info?.name ?? "Channel";
      commands.deleteChannel(ch);
      if (info?.audioClip) announce({ text: `Deleted ${name} and its Arrangement clips. Ctrl+Z restores them.` });
      else announce({ text: `Deleted ${name}. Its notes are kept.`, action: { label: "Restore", run: () => commands.restoreChannel(ch) } });
    },
    [commands, store],
  );
  // The channel you're editing was deleted (by you or your partner): move to one that's still there.
  const liveChs = liveChannels(snapshot.channels).map((c) => c.ch);
  useEffect(() => {
    if (liveChs.length && !liveChs.includes(channel)) setChannelRaw(liveChs.find((ch) => ch === 4) ?? liveChs[0]!);
  }, [liveChs.join(","), channel]); // eslint-disable-line react-hooks/exhaustive-deps

  const onChannelCommit = useCallback(
    (ch: ChannelIndex, patch: Partial<ChannelSettings>) => commands.setChannel(ch, patch),
    [commands],
  );

  // The engine always follows what's selected, the mode, the shared tempo and channel settings.
  useEffect(() => engine.update(program, snapshot.bpm), [program, snapshot.bpm]);
  useEffect(() => engine.setChannels(channels), [channels]);

  // The mixer: shared settings (with a fader's local preview), and this screen's mute and solo.
  const [mixerPreview, setMixerPreview] = useState<{ n: number; patch: { vol?: number; pan?: number; sep?: number } } | null>(null);
  const mixerTracks = useMemo(
    () => (mixerPreview ? snapshot.mixer.map((t) => (t.n === mixerPreview.n ? { ...t, ...mixerPreview.patch } : t)) : snapshot.mixer),
    [snapshot.mixer, mixerPreview],
  );
  const onMixerPreview = useCallback(
    (n: number, patch: { vol?: number; pan?: number; sep?: number } | null) => setMixerPreview(patch ? { n, patch } : null),
    [],
  );
  const [mixerMuted, setMixerMuted] = useState<ReadonlySet<number>>(new Set());
  const [mixerSolo, setMixerSolo] = useState<number | null>(null);
  useEffect(() => engine.setMixer(mixerTracks, snapshot.bpm), [mixerTracks, snapshot.bpm]);
  useEffect(() => engine.setTrackMix(mixerMuted, mixerSolo), [mixerMuted, mixerSolo]);

  // "Create automation clip" (FL): right-click a knob or fader; the clip covers the song (at
  // least 4 bars) on the first free Arrangement track, and the Arrangement is shown.
  const [automateMenu, setAutomateMenu] = useState<{ x: number; y: number; target: string; value: number } | null>(null);
  const openAutomate = useCallback((at: { x: number; y: number }, target: string, value: number) => setAutomateMenu({ ...at, target, value }), []);
  const createAutomation = (target: string, value: number) => {
    const len = Math.max(snapshot.clips.reduce((end, c) => Math.max(end, c.clip.tick + c.clip.len), 0), 4 * BAR_TICKS);
    if (!commands.addAutomationClip(target, value, len)) return;
    setViews((v) => (v.arrangement ? v : { ...v, arrangement: true }));
    announce({ text: `Automation clip added: ${automationLabel(target, snapshot)}` });
  };
  const autoLabel = useCallback((target: string) => automationLabel(target, snapshot), [snapshot]);
  const sampleNames = useMemo(() => new Map(snapshot.samples.map((s) => [s.id, s.info.name])), [snapshot.samples]);
  // Samples: partners' files come from the room. Every sample a live channel uses is kept
  // loaded; one that hasn't arrived yet (a partner's upload still going) is tried again.
  useEffect(() => {
    samples.setRemote(room ? roomFiles(room.roomId, room.token) : null);
    if (!room) return;
    // A project opened from a backup: its samples are on this device; the room needs them.
    const key = `${RESTORED_KEY}${room.roomId}`;
    try {
      const ids = JSON.parse(sessionStorage.getItem(key) ?? "[]") as string[];
      sessionStorage.removeItem(key);
      for (const id of ids) void samples.upload(id);
    } catch {
      /* storage unavailable: partners will see "Missing sample" until it is uploaded another way */
    }
  }, [room]);
  const usedSamples = useMemo(
    () =>
      [
        ...new Set([
          ...liveChannels(snapshot.channels).flatMap((c) => (c.instrument === "sampler" && c.sample ? [c.sample] : [])),
          ...snapshot.clips.flatMap((c) => (isAudioClip(c.clip) ? [c.clip.sample] : [])),
        ]),
      ]
        .sort()
        .join(" "),
    [snapshot.channels, snapshot.clips],
  );
  // Hold the samples in use: retain only the ones added, release only the ones removed. (Releasing
  // all and retaining them again dropped every decoded sample on any change, so sampler channels and
  // audio clips went silent until all were decoded again: cross-check finding 10.)
  const heldSamples = useRef<Set<string>>(new Set());
  useEffect(() => {
    const next = new Set(usedSamples ? usedSamples.split(" ") : []);
    const held = heldSamples.current;
    for (const id of next) if (!held.has(id)) void samples.retain(id);
    for (const id of held) if (!next.has(id)) samples.release(id);
    heldSamples.current = next;
    const retry = setInterval(() => {
      for (const id of next) if (["missing", "failed"].includes(samples.status(id))) void samples.retry(id);
    }, SAMPLE_RETRY_MS);
    return () => clearInterval(retry);
  }, [usedSamples]);
  // Leaving the studio releases them all.
  useEffect(
    () => () => {
      heldSamples.current.forEach((id) => samples.release(id));
      heldSamples.current = new Set();
    },
    [],
  );
  useEffect(() => engine.setMix(muted, solo), [muted, solo]);
  useEffect(
    () =>
      undo.onChange(({ type, step }) => {
        announce({ text: `${type === "undo" ? "Undid" : "Redid"}: ${step.label}` });
        if (step.patternId && store.pattern(step.patternId)?.deleted === null)
          setSelectedId(step.patternId);
      }),
    [undo, store, setSelectedId],
  );

  // If anything fails later, the error screen can still save a backup of this project; leaving the
  // studio stops the audio (cross-check finding 43).
  const [crashRender, setCrashRender] = useState(false);
  const backupNow = useRef<() => Promise<void>>(async () => {});
  useEffect(() => {
    setBackupHandler(() => backupNow.current());
    return () => {
      setBackupHandler(null);
      engine.stop();
    };
  }, []);
  // This device stopped saving the project (finding 37): say so, with Reload.
  useEffect(() => {
    const onFailed = () =>
      announce({ text: "Not saving on this device. Reload to keep saving here", action: { label: "Reload", run: () => location.reload() } });
    window.addEventListener(LOCAL_SAVE_FAILED, onFailed);
    // Opened without this device's storage (blocked or broken): it works from the server only.
    if (localSavingOff) announce({ text: "Not saved on this device: its storage didn't open. The project is on the server" });
    return () => window.removeEventListener(LOCAL_SAVE_FAILED, onFailed);
  }, []);

  // A .dawble file dropped anywhere a panel doesn't take it: offer to open it as a new project.
  const openFileNow = useRef<(file: File) => Promise<void>>(async () => {});
  useEffect(() => {
    const projectIn = (e: DragEvent) => [...(e.dataTransfer?.items ?? [])].some((i) => i.kind === "file");
    const onOver = (e: DragEvent) => {
      if (!e.defaultPrevented && projectIn(e)) e.preventDefault(); // allow the drop instead of the browser opening the file
    };
    const onDrop = (e: DragEvent) => {
      if (e.defaultPrevented) return;
      const file = [...(e.dataTransfer?.files ?? [])].find((f) => isProjectFile(f.name));
      if (!file) return;
      e.preventDefault();
      announce({ text: `Open ${file.name} as a new shared project? This one stays as it is`, action: { label: "Open", run: () => void openFileNow.current(file) } });
    };
    window.addEventListener("dragover", onOver);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragover", onOver);
      window.removeEventListener("drop", onDrop);
    };
  }, []);

  // An edit refused at a project limit (too many notes, clips, patterns or samples): say so.
  useEffect(() => {
    const onLimitEvent = (e: Event) => announce({ text: `${(e as CustomEvent<string>).detail}. Nothing was changed.` });
    window.addEventListener(LIMIT_EVENT, onLimitEvent);
    return () => window.removeEventListener(LIMIT_EVENT, onLimitEvent);
  }, []);

  // ---------- Presence: where we are and what we're playing ----------
  // The panel under the pointer; it stays when the pointer goes to the top bar.
  useEffect(() => {
    if (!room) return;
    const onOver = (e: Event) => {
      const panel = panelOf(e.target instanceof Element ? e.target : null);
      if (panel) room.presence.setWhere(panel);
    };
    document.addEventListener("pointerover", onOver);
    return () => document.removeEventListener("pointerover", onOver);
  }, [room]);
  useEffect(
    () => room?.presence.setView(pattern?.id ?? null, channel),
    [room, pattern?.id, channel],
  );
  useEffect(() => {
    if (!room) return;
    const publish = () =>
      room.presence.setTransport({
        playing: transport.state === "playing",
        patternId: transport.state === "playing" && !transport.song ? (pattern?.id ?? null) : null,
        song: transport.state === "playing" && transport.song,
        bpm: snapshot.bpm,
        loopTicks: engine.loopTicks(),
        tick: engine.positionTick() ?? 0,
      });
    publish();
    if (transport.state !== "playing") return;
    // Refresh every 5 s while playing so a late joiner's view of our playhead stays accurate.
    const timer = setInterval(publish, 5_000);
    return () => clearInterval(timer);
  }, [room, transport, pattern?.id, program?.loopTicks, snapshot.bpm]);

  // Follow: mirror the partner's pattern and channel until you choose your own.
  const followed = peers.find((p) => p.clientId === following);
  useEffect(() => {
    if (following === null) return;
    if (!followed) {
      setFollowing(null);
      return;
    }
    const { patternId, ch } = followed.presence.view;
    if (patternId && store.pattern(patternId)?.deleted === null) setSelectedIdRaw(patternId);
    if (ch !== null) setChannelRaw(ch);
  }, [following, followed, store]);

  // Following: the partner's pointer, for the editor it is in to keep it in view (Follow copies
  // where they're looking, not only what: roadmap item).
  const followPointer = followed?.presence.pointer ?? null;
  const followPiano = followPointer?.panel === "pianoroll" && followPointer.patternId === pattern?.id ? { tick: followPointer.x, pitch: followPointer.y } : null;
  const followSong = followPointer?.panel === "arrangement" ? { tick: followPointer.x, track: followPointer.y } : null;

  // A browser that joins before the project arrives starts with no selection; once patterns
  // exist, select the one on screen so everything that follows "your pattern" can see it.
  useEffect(() => {
    if (selectedId === null && pattern) setSelectedIdRaw(pattern.id);
  }, [selectedId, pattern]);

  // A partner binned the pattern you're on: say so and offer Restore.
  useEffect(() => {
    if (!selectedId) return;
    const p = store.pattern(selectedId);
    if (!p || p.deleted === null) return;
    if (localDeletes.current.delete(selectedId)) return;
    announce({
      text: `${p.name} was deleted`,
      action: { label: "Restore", run: () => commands.restorePattern(p.id) },
    });
  }, [snapshot, selectedId, store, commands]);

  // Test and debugging hooks (docs/07-testing.md).
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    Object.assign(window, {
      __dawble: {
        contentHash: () => contentHash(store.get()),
        scheduledEvents: engine.scheduledEvents,
        commands,
        store,
        undo,
        /** The sample store: status and peaks of each sample. */
        samples,
        /** The audio engine itself, for debugging timing. */
        engine,
        /** Partners' presence as this screen sees it. */
        peers: () => room?.presence.getPeers().map((p) => p.presence) ?? [],
        /** Heard loop position (tick), or null when stopped. */
        position: () => engine.positionTick(),
        /** The heard position together with the shared (server) clock, read at the same instant. */
        positionAt: () => ({ tick: engine.positionTick(), server: serverNow() }),
        /** What the effect in a mixer slot is doing right now (the compressor), or null. */
        effectMeter: (n: number, slot: number) => engine.effectMeter(n, slot),
        /** Each mixer track's [left, right] peak level right now. */
        levels: () => engine.levels(),
        /** Makes a component throw while rendering, to check the error screen (tests). */
        crashRender: () => setCrashRender(true),
        /** The ids of the notes the song would play ("clip/note#repeat"). */
        songProgramKeys: () => {
          const p = store.get();
          return songProgram(p.clips, p.patterns, new Set(), p.swing).notes.map((n) => n.id);
        },
        /** The loudest sample of a pattern's export between two times (seconds). */
        renderPeakIn: async (patternId: string, from: number, to: number) => {
          const p = store.pattern(patternId);
          if (!p) return 0;
          const audio = await engine.render(patternProgram(p, store.get().swing), store.get().bpm);
          let peak = 0;
          const a = Math.round(from * audio.sampleRate);
          const b = Math.min(audio.length, Math.round(to * audio.sampleRate));
          for (let c = 0; c < audio.numberOfChannels; c++) for (const v of audio.getChannelData(c).subarray(a, b)) peak = Math.max(peak, Math.abs(v));
          return peak;
        },
        /** A pattern's export between two times (seconds): its pitch in Hz from zero crossings (left channel). */
        renderHz: async (patternId: string, from: number, to: number) => {
          const p = store.pattern(patternId);
          if (!p) return 0;
          const audio = await engine.render(patternProgram(p, store.get().swing), store.get().bpm);
          const d = audio.getChannelData(0).subarray(Math.round(from * audio.sampleRate), Math.round(to * audio.sampleRate));
          let crossings = 0;
          for (let i = 1; i < d.length; i++) if (d[i - 1]! <= 0 && d[i]! > 0) crossings++;
          return crossings / (d.length / audio.sampleRate);
        },
        /** A pattern's export between two times (seconds): the loudest sample on the left and on the right. */
        renderPeakLR: async (patternId: string, from: number, to: number) => {
          const p = store.pattern(patternId);
          if (!p) return [0, 0];
          const audio = await engine.render(patternProgram(p, store.get().swing), store.get().bpm);
          const a = Math.round(from * audio.sampleRate);
          const b = Math.min(audio.length, Math.round(to * audio.sampleRate));
          return [0, 1].map((c) => {
            let peak = 0;
            for (const v of audio.getChannelData(Math.min(c, audio.numberOfChannels - 1)).subarray(a, b)) peak = Math.max(peak, Math.abs(v));
            return peak;
          });
        },
        /** The loudest of the last 16 samples before the render's sound stops: a click shows as a high value. */
        renderStopLevel: async (patternId: string) => {
          const p = store.pattern(patternId);
          if (!p) return null;
          const audio = await engine.render(patternProgram(p, store.get().swing), store.get().bpm);
          const data = audio.getChannelData(0);
          let last = data.length - 1;
          while (last > 0 && Math.abs(data[last]!) < 1e-5) last--;
          let peak = 0;
          for (const v of data.subarray(Math.max(0, last - 16), last + 1)) peak = Math.max(peak, Math.abs(v));
          return peak;
        },
        /** A pattern's export: its length in seconds and the loudest of its last 10 ms (dB). */
        renderEnd: async (patternId: string) => {
          const p = store.pattern(patternId);
          if (!p) return null;
          const audio = await engine.render(patternProgram(p, store.get().swing), store.get().bpm);
          let peak = 0;
          const from = audio.length - Math.round(0.01 * audio.sampleRate);
          for (let c = 0; c < audio.numberOfChannels; c++) for (const v of audio.getChannelData(c).subarray(from)) peak = Math.max(peak, Math.abs(v));
          return { seconds: audio.length / audio.sampleRate, endDb: peak > 0 ? 20 * Math.log10(peak) : -Infinity };
        },
        /** The stems of a pattern summed, against all channels rendered the same way: the largest difference. */
        stemsVsMix: async (patternId: string) => {
          const p = store.pattern(patternId);
          if (!p) return null;
          const program = patternProgram(p, store.get().swing);
          const stems = await engine.renderStems(program, store.get().bpm);
          const mix = await engine.renderStemsMix(program, store.get().bpm);
          let diff = 0;
          let loud = 0;
          for (let c = 0; c < mix.numberOfChannels; c++) {
            const m = mix.getChannelData(c);
            for (let i = 0; i < m.length; i++) {
              let sum = 0;
              for (const s of stems) sum += i < s.audio.length ? s.audio.getChannelData(c)[i]! : 0;
              diff = Math.max(diff, Math.abs(sum - m[i]!));
              loud = Math.max(loud, Math.abs(m[i]!));
            }
          }
          return { diff, loud, stems: stems.length };
        },
        /** Renders the song offline; resolves to its loudest sample (0–1). */
        renderSongPeak: async () => {
          const p = store.get();
          const audio = await engine.render(songProgram(p.clips, p.patterns, new Set(), p.swing), p.bpm);
          let peak = 0;
          for (let c = 0; c < audio.numberOfChannels; c++) for (const v of audio.getChannelData(c)) peak = Math.max(peak, Math.abs(v));
          return peak;
        },
        /** Renders a pattern offline; resolves to its loudest sample (0–1), to check what is heard. */
        renderPeak: async (patternId: string) => {
          const p = store.pattern(patternId);
          if (!p) return 0;
          const audio = await engine.render(patternProgram(p, store.get().swing), store.get().bpm);
          let peak = 0;
          for (let c = 0; c < audio.numberOfChannels; c++) for (const v of audio.getChannelData(c)) peak = Math.max(peak, Math.abs(v));
          return peak;
        },
        renderWavBytes: async (patternId: string) => {
          const p = store.pattern(patternId);
          return p ? (await engine.renderWav(patternProgram(p, store.get().swing), store.get().bpm)).size : 0;
        },
      },
    });
  }, [store, commands, undo, room]);

  const { play, togglePlay, playStop, pause, stop, seek, together } = useTransportControls({
    presence: room?.presence,
    peers,
    program,
    bpm: snapshot.bpm,
    store,
    selectPattern: setSelectedIdRaw,
    setMode,
    songProgram: getSong,
  });
  const [invite, setInvite] = useState<{ link: string; copied: boolean } | null>(null);

  // The start page lists projects opened here, with the partners seen in them.
  useEffect(() => {
    if (room) touchRecent(room.roomId);
  }, [room]);
  useEffect(() => {
    if (room && (snapshot.projectName || connection === "synced")) noteProjectName(room.roomId, snapshot.projectName);
  }, [room, snapshot.projectName, connection]);
  useEffect(() => {
    document.title = snapshot.projectName ? `${snapshot.projectName} · DAWble` : "DAWble";
    return () => { document.title = "DAWble"; };
  }, [snapshot.projectName]);
  const peerNames = peers.map((p) => p.presence.user.name).join("\n");
  useEffect(() => {
    if (room && peerNames) notePeople(room.roomId, peerNames.split("\n"));
  }, [room, peerNames]);

  /**
   * Before an export: every sample the music uses, loaded (from this device or the room). Returns
   * how many couldn't be had, so the export can say they are silent in it (cross-check finding 5).
   */
  const samplesForExport = async () => {
    const ids = usedSamples ? usedSamples.split(" ") : [];
    const loaded = await Promise.all(ids.map((id) => samples.load(id)));
    return loaded.filter((a) => !a).length;
  };
  const missingNote = (n: number) => (n ? ` · ${n} sample${n === 1 ? "" : "s"} not available here, silent in it` : "");

  /** The export settings window: which export it is for (finding 24), or null. */
  const [exportAsk, setExportAsk] = useState<"WAV" | "stems" | null>(null);
  /** Cancels the stems export in progress. */
  const exportAbort = useRef<AbortController | null>(null);
  /** What an export plays: the loop when one is set and chosen, else the whole pattern or song. */
  const exportProgram = (s: ExportSettings) => (s.loopOnly ? program : fullProgram);

  const exportWav = async (settings: ExportSettings) => {
    const p = exportProgram(settings);
    if (!p) return;
    const name = p.kind === "song" ? "Song" : (pattern?.name ?? "Pattern");
    setExporting(true);
    try {
      const missing = await samplesForExport();
      download(await engine.renderWav(p, snapshot.bpm, settings.format, settings.rate), `${name}.wav`);
      announce({ text: `Exported ${name}.wav${missingNote(missing)}` });
    } catch (e) {
      announce({ text: `Export failed: ${e instanceof Error ? e.message : String(e)}` });
    } finally {
      setExporting(false);
    }
  };

  /** Downloads bytes as a file. */
  const save = (bytes: Uint8Array, name: string, type: string) => download(new Blob([bytes.slice().buffer], { type }), name);
  const programName = program?.kind === "song" ? "Song" : (pattern?.name ?? "Pattern");

  // Stems: rendered, encoded and zipped one at a time, with progress and Cancel (finding 21).
  const exportStems = async (settings: ExportSettings) => {
    const p = exportProgram(settings);
    if (!p) return;
    setExporting(true);
    const abort = new AbortController();
    exportAbort.current = abort;
    const cancel = { label: "Cancel", run: () => abort.abort() };
    try {
      const missing = await samplesForExport();
      announce({ text: "Exporting stems", action: cancel });
      const blob = await stemsZipStream(
        engine.stems(p, snapshot.bpm, settings.rate),
        settings.format,
        (done, total) => announce({ text: `Exporting stems: ${done} of ${total}`, action: cancel }),
        abort.signal,
      );
      download(blob, `${fileName(programName)} stems.zip`);
      announce({ text: `Exported the stems${missingNote(missing)}` });
    } catch (e) {
      if (abort.signal.aborted) announce({ text: "Stems export cancelled" });
      else announce({ text: `Export failed: ${e instanceof Error ? e.message : String(e)}` });
    } finally {
      exportAbort.current = null;
      setExporting(false);
    }
  };
  const exportMidi = () => {
    if (!program) return;
    save(programToMidi(program, liveChannels(snapshot.channels), snapshot.bpm), `${fileName(programName)}.mid`, "audio/midi");
    announce({ text: `Exported ${fileName(programName)}.mid` });
  };
  const saveBackup = async () => {
    setExporting(true);
    try {
      const name = snapshot.projectName ?? `DAWble ${new Date().toISOString().slice(0, 10)}`;
      const { data, missing } = await backupZip(store.doc);
      save(data, `${fileName(name)}.dawble`, "application/x-dawble");
      announce({ text: missing ? `Project file saved · ${missing} sample${missing === 1 ? "" : "s"} not on this device, not included` : "Project file saved" });
    } finally {
      setExporting(false);
    }
  };
  backupNow.current = saveBackup;
  /** Opens a .dawble file as a new shared project (this one stays as it is). */
  const openFile = async (file: File) => {
    setExporting(true);
    try {
      location.assign(`/p/${await openProjectFile(file)}`);
    } catch (e) {
      announce({ text: `${file.name}: ${e instanceof Error ? e.message : String(e)}` });
      setExporting(false);
    }
  };
  const projectInput = useRef<HTMLInputElement>(null);
  openFileNow.current = openFile;
  const midiInput = useRef<HTMLInputElement>(null);
  const importMidi = async (file: File) => {
    if (!pattern) return;
    try {
      const { tracks, cut } = midiToTracks(new Uint8Array(await file.arrayBuffer()));
      if (!tracks.length) {
        announce({ text: `${file.name}: no notes in it` });
        return;
      }
      const made = commands.importTracks(pattern.id, tracks, `Import ${file.name}`);
      if (!made.length) return; // refused (a limit): the command has said why
      setChannel(made[0]!);
      const after = cut ? `. ${cut.toLocaleString("en-GB")} note${cut === 1 ? "" : "s"} after bar 16 left out (a pattern is at most 16 bars)` : "";
      const drums = tracks.some((t) => t.drums) ? ". Its drums are a Sampler channel: drop a sound on it to hear them" : "";
      announce({ text: `Imported ${made.length} track${made.length === 1 ? "" : "s"} from ${file.name}${after}${drums}. Ctrl+Z undoes it` });
    } catch (e) {
      announce({ text: `${file.name}: ${e instanceof Error ? e.message : "couldn't be read"}` });
    }
  };

  const toggleMute = useCallback((ch: number) => {
    setMuted((m) => {
      const next = new Set(m);
      if (next.has(ch)) next.delete(ch);
      else next.add(ch);
      return next;
    });
  }, []);
  const toggleSolo = useCallback((ch: number) => setSolo((s) => (s === ch ? null : ch)), []);

  // Global shortcuts. Editors handle their own keys when focused.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest("input, textarea, select")) return;
      // A focused control already used this key (Enter on a step, Escape in a menu): leave it there.
      if (e.defaultPrevented) return;
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      if (e.code === "Space") {
        // FL-style: Space plays and stops (back to the start); Ctrl+Space pauses.
        e.preventDefault();
        if (mod) {
          if (engine.playing) pause();
          else togglePlay();
        } else playStop();
      } else if (mod && key === "s") {
        // Ctrl+S: save the project file (FL's save), not the browser's "save page".
        e.preventDefault();
        void backupNow.current();
      } else if (mod && key === "o") {
        e.preventDefault();
        projectInput.current?.click();
      } else if (mod && key === "z") {
        e.preventDefault();
        if (e.shiftKey) undo.redo();
        else undo.undo();
      } else if (mod && key === "y") {
        e.preventDefault();
        undo.redo();
      } else if (e.key === "F9") {
        e.preventDefault();
        raiseOrToggle("mixer");
      } else if (e.altKey && ["1", "2", "3", "4", "5", "0"].includes(e.key)) {
        e.preventDefault();
        if (e.key === "0") setMaximised(null);
        else if (e.key === "5") toggleMaximise("mixer");
        else if (e.key === "2") toggleMaximise("sequencer");
        else if (e.key === "3") toggleMaximise("piano");
        else if (e.key === "4") toggleMaximise("arrangement");
        else {
          // Alt+1: the pattern list (opened first if it's folded away).
          collapsePatterns(false);
          requestAnimationFrame(() => document.querySelector<HTMLElement>(".patternpanel .patternitem-main")?.focus());
        }
      } else if (!mod && !e.altKey && key === "l") setMode((m) => (m === "song" ? "pattern" : "song"));
      else if (!mod && !e.altKey && !e.shiftKey && TOOL_KEYS[key]) {
        // Tool keys act on the focused window (FL): the Arrangement's tools when it has focus,
        // otherwise the Piano Roll's.
        const t = TOOL_KEYS[key];
        if ((document.activeElement as HTMLElement | null)?.closest?.(".arrangement")) setArrTool(t);
        else if (t !== "slip") setTool(t);
      }
      else if (e.key === "Escape" && following !== null) setFollowing(null);
      else if (e.key === "Escape" && maximised) setMaximised(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [togglePlay, playStop, pause, undo, maximised, following, toggleMaximise, collapsePatterns, raiseOrToggle]);

  // Docked panels stack top to bottom; a splitter under a panel resizes it. Floating panels are
  // windows on top and take no room in the stack.
  const shown = (panel: PanelName) =>
    views[panel] && !floating[panel] && (maximised === null || maximised === panel);
  /** The panel on top: the last clicked or raised of those on screen. */
  const topPanel = front.filter((p) => (floating[p] ? views[p] : shown(p))).at(-1);
  const win = (panel: PanelName): WindowControls => ({
    maximised: maximised === panel,
    onMaximise: () => toggleMaximise(panel),
    floating: floating[panel] !== null,
    onFloat: () => toggleFloat(panel),
    name: PANEL_LABELS[panel],
    onClose: () => toggleView(panel),
  });
  const slot = (panel: PanelName, row: number) => {
    const rect = floating[panel];
    return {
      row,
      hidden: rect ? !views[panel] : !shown(panel),
      float: rect ? visibleFloatRect(rect, workspaceBounds) : null,
      bounds: workspaceBounds,
      z: front.indexOf(panel),
      maximised: maximised === panel,
      onToggleMaximise: () => toggleMaximise(panel),
      active: topPanel === panel,
      onFront: () => bringToFront(panel),
      onUndock: (rect: FloatRect) => {
        setMaximised((m) => (m === panel ? null : m));
        setFloating((f) => ({ ...f, [panel]: rect }), false);
        bringToFront(panel);
      },
      onFloatChange: (rect: FloatRect, final: boolean) => setFloating((f) => ({ ...f, [panel]: rect }), final),
    };
  };
  const visible = PANEL_ORDER.filter(shown);
  const lastVisible = visible[visible.length - 1];
  const splitAfter = (panel: PanelName) => shown(panel) && panel !== lastVisible;
  const rowOf = (panel: PanelName) =>
    !shown(panel)
      ? "0"
      : visible.length === 1
        ? "minmax(0, 1fr)"
        : panel === "piano"
          ? "minmax(196px, 1fr)"
          : panel === lastVisible && (panel !== "mixer" || !shown("piano"))
            ? "minmax(100px, 1fr)"
            : panel === "sequencer" && !heights.sequencer
              ? "fit-content(36%)"
              : panel === "mixer"
                ? `minmax(224px, min(${heights.mixer}px, 53%))`
                : `minmax(96px, min(${heights[panel]}px, 42%))`;
  const editorRows = [
    rowOf("arrangement"),
    splitAfter("arrangement") ? "5px" : "0",
    rowOf("sequencer"),
    splitAfter("sequencer") ? "5px" : "0",
    rowOf("piano"),
    shown("piano") && shown("mixer") ? "5px" : "0",
    rowOf("mixer"),
  ].join(" ");

  const split = useRef<{ panel: "arrangement" | "sequencer" | "mixer"; y: number; h: number } | null>(null);
  const onSplitDown = (panel: "arrangement" | "sequencer" | "mixer") => (e: PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    // A fitted Sequencer starts the drag from the height it has on screen.
    const onScreen = document.querySelector(`.panel.${panel === "sequencer" ? "sequencer" : panel}`)?.parentElement?.getBoundingClientRect().height ?? 0;
    split.current = { panel, y: e.clientY, h: onScreen };
  };
  const onSplitMove = (e: PointerEvent<HTMLDivElement>) => {
    const sp = split.current;
    if (!sp) return;
    // The Mixer is below its splitter: dragging up makes it taller.
    const dy = (e.clientY - sp.y) * (sp.panel === "mixer" ? -1 : 1);
    const min = sp.panel === "mixer" ? 224 : 96;
    const h = Math.min(Math.max(min, sp.h + dy), Math.max(min, workspaceBounds.height - 140));
    setHeights((hs) => ({ ...hs, [sp.panel]: h }));
  };
  const onSplitUp = () => {
    const sp = split.current;
    split.current = null;
    if (sp) remember(HEIGHT_KEYS[sp.panel], String(heights[sp.panel]));
  };
  const splitter = (panel: "arrangement" | "sequencer") => {
    const below = PANEL_ORDER.slice(PANEL_ORDER.indexOf(panel) + 1).find(shown);
    return (
      <div
        className="studio-split"
        role="separator"
        aria-orientation="horizontal"
        aria-label={`Resize ${PANEL_LABELS[panel]} and ${below ? PANEL_LABELS[below] : "the panel below"}`}
        data-hidden={!splitAfter(panel) || undefined}
        style={{ gridRow: panel === "arrangement" ? 2 : 4 }}
        onPointerDown={onSplitDown(panel)}
        onPointerMove={onSplitMove}
        onPointerUp={onSplitUp}
        onDoubleClick={() => {
          setHeights((hs) => ({ ...hs, [panel]: DEFAULT_HEIGHTS[panel] }));
          remember(HEIGHT_KEYS[panel], String(DEFAULT_HEIGHTS[panel]));
        }}
        data-hint="Split"
        data-hint-keys={panel === "sequencer" ? "drag to resize · double-click to fit the channels" : "drag to resize · double-click to reset"}
      />
    );
  };

  // Moving a playhead switches to the mode it belongs to, as in FL Studio.
  const seekSong = useCallback(
    (tick: number, final: boolean) => {
      if (mode !== "song") {
        setMode("song");
        engine.update(withLoop(songRef.current), snapshot.bpm);
      }
      seek(tick, final);
    },
    [mode, seek, snapshot.bpm, withLoop],
  );
  const seekPattern = useCallback(
    (tick: number, final: boolean) => {
      if (mode !== "pattern" && pattern) {
        setMode("pattern");
        engine.update(withLoop(patternProgram(pattern, swing)), snapshot.bpm);
      }
      seek(tick, final);
    },
    [mode, seek, pattern, snapshot.bpm, swing, withLoop],
  );
  // The Piano Roll's play button (FL): plays the pattern being edited, switching to Pattern mode;
  // pressed again while playing, it pauses (FL's button has no stop).
  const playPattern = useCallback(() => {
    if (engine.playing) {
      pause();
      return;
    }
    if (!pattern) return;
    const p = withLoop(patternProgram(pattern, swing));
    if (mode !== "pattern") {
      setMode("pattern");
      engine.update(p, snapshot.bpm);
    }
    play(p);
  }, [pause, play, pattern, mode, snapshot.bpm, swing, withLoop]);
  const toggleTrackMute = useCallback(
    (track: number) =>
      setMutedTracks((m) => {
        const next = new Set(m);
        if (next.has(track)) next.delete(track);
        else next.add(track);
        return next;
      }),
    [],
  );

  const copyInvite = async () => {
    const link = room ? inviteLink(room.roomId) : null;
    if (!link) return;
    const copied = await navigator.clipboard?.writeText(link).then(
      () => true,
      () => false,
    );
    setInvite({ link, copied: Boolean(copied) || copyWithSelection(link) });
  };

  return (
    <div
      className="studio"
      data-following={followed ? true : undefined}
      style={followed ? ({ "--person": `var(--${followed.color})` } as CSSProperties) : undefined}
    >
      {editingIdentity && onIdentity && (
        <IdentityDialog
          taken={new Map(peers.map((p) => [p.color, p.presence.user.name]))}
          onCancel={() => setEditingIdentity(false)}
          onDone={(next) => {
            setEditingIdentity(false);
            onIdentity(next);
            room?.presence.setIdentity(next);
          }}
        />
      )}
      {crashRender && <ThrowOnRender />}
      <TopBar
        projectName={snapshot.projectName}
        onRenameProject={(name) => {
          commands.setProjectName(name);
          if (room) noteProjectName(room.roomId, store.get().projectName);
        }}
        room={
          room
            ? {
                peers,
                identity: shownIdentity,
                following,
                onFollow: (id) => setFollowing((f) => (f === id ? null : id)),
                onInvite: () => void copyInvite(),
                onEditIdentity: () => setEditingIdentity(true),
                together,
              }
            : undefined
        }
        pattern={pattern}
        patternNumber={patternNumber}
        bpm={snapshot.bpm}
        playing={transport.state === "playing"}
        exporting={exporting}
        onTogglePlay={togglePlay}
        onStop={stop}
        onBpm={(bpm) => commands.setBpm(bpm)}
        onExport={() => setExportAsk("WAV")}
        onExportStems={() => setExportAsk("stems")}
        onExportMidi={exportMidi}
        onBackup={() => void saveBackup()}
        onOpenFile={() => projectInput.current?.click()}
        onImportMidi={() => midiInput.current?.click()}
        onBackups={room ? () => setBackupsOpen(true) : undefined}
        mode={mode}
        onMode={setMode}
        views={views}
        onToggleView={raiseOrToggle}
        onResetLayout={resetLayout}
        songEmpty={snapshot.clips.length === 0}
      />
      <div
        ref={workspace}
        className="studio-main"
        data-patterns={patternsCollapsed ? "collapsed" : undefined}
        data-browser={browserCollapsed ? "collapsed" : undefined}
      >
        <SoundBrowser collapsed={browserCollapsed} onCollapsed={collapseBrowser} projectSamples={snapshot.samples} onRemoveSample={commands.removeSample} />
        <PatternPanel
          collapsed={patternsCollapsed}
          onCollapsed={collapsePatterns}
          snapshot={snapshot}
          live={live}
          selectedId={pattern?.id ?? null}
          onSelect={setSelectedId}
          onDelete={(id) => {
            localDeletes.current.add(id);
            commands.deletePattern(id);
          }}
          onSplit={(id) => {
            const name = store.pattern(id)?.name ?? "Pattern";
            localDeletes.current.add(id); // the original goes to the bin: no "was deleted" message
            const made = commands.splitPatternByChannel(id);
            if (!made.length) {
              localDeletes.current.delete(id);
              announce({ text: `Can't split ${name}: it needs notes on two or more channels, and room for more patterns` });
              return;
            }
            setSelectedId(made[0]!);
            announce({
              text: `Split ${name} into ${made.length} patterns. The original is in the bin.`,
              action: { label: "Undo", run: () => undo.undo() },
            });
          }}
          peers={peers}
          commands={commands}
        />
        <div className="studio-editors" style={{ gridTemplateRows: editorRows } as CSSProperties}>
          <PanelSlot {...slot("arrangement", 1)}>
            <Arrangement
              follow={followSong}
              key={layoutRevision}
              autoLabel={autoLabel}
              samples={snapshot.samples}
              bpm={snapshot.bpm}
              channels={channels}
              clips={snapshot.clips}
              patterns={snapshot.patterns}
              selectedPatternId={pattern?.id ?? null}
              onSelectPattern={setSelectedId}
              pickedAudio={pickedAudio}
              onPickAudio={(id, clip) => setPickedAudio({ id, clip })}
              onOpenPattern={(id) => {
                setSelectedId(id);
                setViews((v) => (v.piano ? v : { ...v, piano: true }));
              }}
              commands={commands}
              mutedTracks={mutedTracks}
              onToggleTrackMute={toggleTrackMute}
              songTicks={song.loopTicks}
              onSeek={seekSong}
              onTimeSelection={(r) =>
                setLoopRange((cur) => (r ? { kind: "song", id: SONG_ID, start: r[0], end: r[1] } : cur?.kind === "song" ? null : cur))
              }
              peers={peers}
              presence={room?.presence}
              trackNames={snapshot.trackNames}
              win={win("arrangement")}
              tool={arrTool}
              onTool={setArrTool}
            />
          </PanelSlot>
          {splitter("arrangement")}
          <PanelSlot {...slot("sequencer", 3)}>
            <SequencerPanel
              layoutRevision={layoutRevision}
              onPlayPattern={playPattern}
              playingPattern={transport.state === "playing" && !transport.song && transport.patternId === pattern?.id}
              onDeleteChannel={deleteChannel}
              pattern={pattern}
              commands={commands}
              channel={channel}
              onChannel={setChannel}
              onOpenPianoRoll={openChannelPianoRoll}
              muted={muted}
              solo={solo}
              onMute={toggleMute}
              onSolo={toggleSolo}
              win={win("sequencer")}
              peers={peers}
              presence={room?.presence}
              channels={channels}
              sampleNames={sampleNames}
              onAutomate={openAutomate}
              swing={swing}
              onSwingPreview={setSwingPreview}
              song={placement}
              onChannelPreview={onChannelPreview}
              onChannelCommit={onChannelCommit}
            />
          </PanelSlot>
          {splitter("sequencer")}
          <PanelSlot {...slot("piano", 5)}>
            <PianoRoll
              follow={followPiano}
              layoutRevision={layoutRevision}
              channels={channels}
              pattern={pattern}
              channel={channel}
              onChannel={setChannel}
              tool={tool}
              onTool={setTool}
              commands={commands}
              win={win("piano")}
              peers={peers}
              presence={room?.presence}
              onSeek={seekPattern}
              onTimeSelection={(r) =>
                setLoopRange((cur) =>
                  r && pattern ? { kind: "pattern", id: pattern.id, start: r[0], end: r[1] } : cur?.kind === "pattern" ? null : cur,
                )
              }
              onPlayPattern={playPattern}
              playingPattern={transport.state === "playing" && !transport.song && transport.patternId === pattern?.id}
              projectKey={snapshot.key}
              onKey={(key) => commands.setKey(key)}
              song={placement}
            />
          </PanelSlot>
          <div
            className="studio-split"
            role="separator"
            aria-orientation="horizontal"
            aria-label="Resize Piano Roll and Mixer"
            data-hidden={!(shown("piano") && shown("mixer")) || undefined}
            style={{ gridRow: 6 }}
            onPointerDown={onSplitDown("mixer")}
            onPointerMove={onSplitMove}
            onPointerUp={onSplitUp}
            onDoubleClick={() => setHeights((hs) => ({ ...hs, mixer: DEFAULT_HEIGHTS.mixer }))}
            data-hint="Split"
            data-hint-keys="drag to resize the Mixer · double-click to reset"
          />
          <PanelSlot {...slot("mixer", 7)}>
            <MixerPanel
              tracks={snapshot.mixer}
              channels={channels}
              commands={commands}
              win={win("mixer")}
              muted={mixerMuted}
              solo={mixerSolo}
              onMute={(n) => setMixerMuted((m) => (m.has(n) ? new Set([...m].filter((x) => x !== n)) : new Set([...m, n])))}
              onSolo={(n) => setMixerSolo((s) => (s === n ? null : n))}
              onPreview={onMixerPreview}
              onAutomate={openAutomate}
              peers={peers}
              presence={room?.presence}
              bpm={snapshot.bpm}
            />
          </PanelSlot>
        </div>
      </div>
      <input
        ref={projectInput}
        type="file"
        accept={PROJECT_FILE_ACCEPT}
        hidden
        onChange={(e) => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = "";
          if (file) void openFile(file);
        }}
      />
      <input
        ref={midiInput}
        type="file"
        accept=".mid,.midi,audio/midi"
        hidden
        onChange={(e) => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = "";
          if (file) void importMidi(file);
        }}
      />
      <Tooltips />
      {automateMenu && (
        <Menu
          x={automateMenu.x}
          y={automateMenu.y}
          onClose={() => setAutomateMenu(null)}
          items={[{ label: "Create automation clip", run: () => createAutomation(automateMenu.target, automateMenu.value) }]}
        />
      )}
      {exportAsk && (
        <ExportDialog
          what={exportAsk}
          hasLoop={program !== fullProgram}
          onCancel={() => setExportAsk(null)}
          onExport={(settings) => {
            const what = exportAsk;
            setExportAsk(null);
            void (what === "WAV" ? exportWav(settings) : exportStems(settings));
          }}
        />
      )}
      {backupsOpen && backupApi && (
        <BackupsDialog
          backups={backupApi}
          onClose={() => setBackupsOpen(false)}
          onRestored={(at) => {
            setBackupsOpen(false);
            announce({ text: `Restored the backup from ${new Date(at).toLocaleString()}. The project before it is the newest backup` });
          }}
        />
      )}
      {invite && (
        <InvitePopup
          link={invite.link}
          copied={invite.copied}
          onCopy={() => void copyInvite()}
          onClose={() => setInvite(null)}
          onNewLink={
            room
              ? async () => {
                  try {
                    const link = await room.rotateLink();
                    const copied = await navigator.clipboard?.writeText(link).then(() => true, () => false);
                    setInvite({ link, copied: Boolean(copied) || copyWithSelection(link) });
                    announce({ text: "New invite link made: the old one no longer works" });
                  } catch (e) {
                    announce({ text: `No new link: ${e instanceof Error ? e.message : String(e)}` });
                  }
                }
              : undefined
          }
        />
      )}
      {together.invitation && (
        <div className="studio-invitation" role="alertdialog" aria-label="Play together">
          <p>
            <strong>{together.invitation.presence.user.name}</strong> asks to play together. Play, pause, stop
            and the playhead will be shared until either of you stops it.
          </p>
          <button className="toolbtn dialog-primary" onClick={() => together.accept(together.invitation!)}>
            Accept
          </button>
          <button className="toolbtn" onClick={() => together.decline(together.invitation!)}>
            Decline
          </button>
        </div>
      )}
      {snapshot.schemaVersion > SCHEMA_VERSION && (
        <div className="studio-newer" role="alert">
          <p>This project was saved by a newer version of DAWble. Edits are off until you reload.</p>
          <button className="toolbtn dialog-primary" onClick={() => location.reload()}>
            Reload to edit
          </button>
        </div>
      )}
      {followed && (
        <div className="studio-follow" role="status">
          Following {followed.presence.user.name} · Esc
        </div>
      )}
      <HintBar>
        <ConnectionStatus state={connection} syncCode={syncCode} serverOnly={localSavingOff} />
      </HintBar>
    </div>
  );
}

/** Throws while rendering (the error screen's test, through __dawble.crashRender in development). */
function ThrowOnRender(): never {
  throw new Error("A test error while drawing the studio");
}
