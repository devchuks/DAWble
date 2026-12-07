/**
 * The top bar, left to right: name, transport, position, tempo, play mode, panel toggles; then
 * the people in the project, and the project's actions (invite, export, full screen, theme,
 * leave). Everything but the readouts is an icon button: the name is spoken, and shown in the
 * hint bar on hover (FL Studio's hint bar). Rearranged 28 Nov 2026: it had grown into one long
 * row of text buttons.
 */
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { BPM_DEFAULT, BPM_MAX, BPM_MIN, PPQ } from "../../shared/schema";
import type { PatternSnapshot } from "../../shared/doc";
import { NumericField } from "../ui/NumericField";
import { TransportButton, ToolButton } from "../ui/ToolButton";
import { PositionReadout, PresenceChip } from "../ui/StatusControls";
import type { Peer } from "../collab/presence";
import { PANEL_NAMES } from "../collab/where";
import { Logo } from "../ui/Logo";
import { PANEL_ACCENTS } from "../ui/accents";
import type { Identity } from "../collab/identity";
import {
  ArrangementGlyph,
  DrawGlyph,
  ExitFullscreenGlyph,
  ExportGlyph,
  FullscreenGlyph,
  InviteGlyph,
  LeaveGlyph,
  MenuGlyph,
  MixerGlyph,
  PauseGlyph,
  PianoRollGlyph,
  PlayGlyph,
  SequencerGlyph,
  StopGlyph,
  ThemeGlyph,
  RestoreGlyph,
  TogetherGlyph,
} from "../ui/icons";
import { hint } from "../ui/hint";
import { usePlayheadFrame } from "./playback";
import { SONG_ID } from "../audio/program";
import type { PlayMode } from "./together";
import { setTheme, setUiSize, THEMES, UI_SIZES, useTheme, useUiSize, setPartnerHighlights, usePartnerHighlights } from "../ui/theme";

export type PanelName = "arrangement" | "sequencer" | "piano" | "mixer";
export const PANEL_LABELS: Record<PanelName, string> = {
  arrangement: "Arrangement",
  sequencer: "Sequencer",
  piano: "Piano Roll",
  mixer: "Mixer",
};
const PANEL_GLYPHS: Record<PanelName, ReactNode> = {
  arrangement: <ArrangementGlyph />,
  sequencer: <SequencerGlyph />,
  piano: <PianoRollGlyph />,
  mixer: <MixerGlyph />,
};

/** Common tempos across genres, from boom bap and R&B through house, trap and drum & bass. */
const BPM_PRESETS = [
  70, 80, 85, 90, 95, 100, 110, 120, 124, 128, 130, 140, 145, 150, 160, 174,
] as const;

interface RoomBar {
  peers: readonly Peer[];
  identity: Identity | undefined;
  following: number | null;
  onFollow: (clientId: number) => void;
  onInvite: () => void;
  onEditIdentity: () => void;
  /** Play-together state and actions (src/app/together.ts). */
  together: {
    linked: Peer | undefined;
    asking: Peer | undefined;
    ask: (peer: Peer) => void;
    end: () => void;
  };
}

interface TopBarProps {
  projectName: string | null;
  onRenameProject: (name: string) => void;
  /** Shared projects only: partners, you, and the invite button. */
  room?: RoomBar;
  pattern: PatternSnapshot | undefined;
  patternNumber: number;
  bpm: number;
  playing: boolean;
  exporting: boolean;
  onTogglePlay: () => void;
  onStop: () => void;
  onBpm: (bpm: number) => void;
  onExport: () => void;
  /** Stems (a zip of WAVs), MIDI, the backup file, and MIDI import. */
  onExportStems: () => void;
  onExportMidi: () => void;
  onBackup: () => void;
  /** Opens a .dawble project file as a new shared project. */
  onOpenFile: () => void;
  onImportMidi: () => void;
  /** The server's backups of a shared project (absent on this device's project). */
  onBackups?: () => void;
  /** Pattern mode plays the selected pattern, Song mode the Arrangement (FL's PAT/SONG). */
  mode: PlayMode;
  onMode: (mode: PlayMode) => void;
  /** Which panels are shown. */
  views: Readonly<Record<PanelName, boolean>>;
  onToggleView: (panel: PanelName) => void;
  onResetLayout: () => void;
  /** Song mode with no clips has nothing to export. */
  songEmpty: boolean;
}

export function TopBar(props: TopBarProps) {
  const { pattern, patternNumber, bpm, playing } = props;
  const [renaming, setRenaming] = useState(false);
  return (
    <header className="topbar">
      <div className="topbar-project-name">
        <a className="topbar-name" href="/" aria-label="DAWble" {...hint("DAWble", "start page: your projects and new ones")}>
          <Logo size={20} />
        </a>
        {renaming ? (
          <input
            aria-label="Project name"
            autoFocus
            defaultValue={props.projectName ?? ""}
            onFocus={(e) => e.currentTarget.select()}
            onBlur={(e) => {
              props.onRenameProject(e.currentTarget.value);
              setRenaming(false);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
              if (e.key === "Escape") setRenaming(false);
            }}
          />
        ) : (
          <button className="toolbtn" aria-label="Rename project" onClick={() => setRenaming(true)} {...hint("Rename project")}>
            <DrawGlyph />
            <span>{props.projectName ?? "Project"}</span>
          </button>
        )}
      </div>
      <div className="topbar-transport">
        {/* Space plays when stopped and stops when playing, so the hint follows it. */}
        <TransportButton label="Stop" shortcut={playing ? "Space" : undefined} glyph={<StopGlyph />} onClick={props.onStop} />
        <TransportButton
          label={playing ? "Pause" : "Play"}
          shortcut={playing ? undefined : "Space"}
          glyph={playing ? <PauseGlyph /> : <PlayGlyph />}
          active={playing}
          onClick={props.onTogglePlay}
        />
      </div>
      <LivePosition patternId={props.mode === "song" ? SONG_ID : (pattern?.id ?? null)} />
      <NumericField
        label="Tempo"
        value={bpm}
        min={BPM_MIN}
        max={BPM_MAX}
        step={1}
        fineStep={0.01}
        defaultValue={BPM_DEFAULT}
        unit="BPM"
        format={(v) => v.toFixed(2)}
        presets={BPM_PRESETS}
        onCommit={props.onBpm}
      />
      <div className="topbar-mode" role="group" aria-label="Play mode">
        <ToolButton
          label="Pattern"
          active={props.mode === "pattern"}
          onClick={() => props.onMode("pattern")}
          hintKeys="Play repeats the selected pattern · L switches"
        />
        <ToolButton
          label="Song"
          active={props.mode === "song"}
          onClick={() => props.onMode("song")}
          hintKeys="Play plays the Arrangement from the song playhead · L switches"
        />
        {props.mode === "pattern" && (
          <span className="topbar-mode-name" {...hint("Playing in Pattern mode", "pick a pattern in the list to change it")}>
            {pattern ? `${String(patternNumber).padStart(2, "0")} ${pattern.name}` : "No pattern"}
          </span>
        )}
      </div>
      <div className="topbar-views" role="group" aria-label="Panels">
        {(Object.keys(PANEL_LABELS) as PanelName[]).map((panel) => (
          <ToolButton
            key={panel}
            label={PANEL_LABELS[panel]}
            glyph={PANEL_GLYPHS[panel]}
            compact
            words="wide"
            active={props.views[panel]}
            accent={PANEL_ACCENTS[panel as keyof typeof PANEL_ACCENTS]}
            onClick={() => props.onToggleView(panel)}
            hintKeys="show or hide this panel"
          />
        ))}
      </div>
      <span className="topbar-spacer" />
      {props.room && (
        <div className="topbar-people" aria-label="People in this project">
          {props.room.peers.map((peer) => (
            <PresenceChip
              key={peer.clientId}
              name={peer.presence.user.name}
              color={`var(--${peer.color})`}
              state={peer.presence.transport.playing ? "playing" : "live"}
              following={props.room!.following === peer.clientId}
              where={peer.presence.where ? PANEL_NAMES[peer.presence.where] : null}
              onFollow={() => props.room!.onFollow(peer.clientId)}
            />
          ))}
          {props.room.identity && (
            <button
              className="topbar-you"
              style={{ "--person": `var(--${props.room.identity.color})` } as CSSProperties}
              onClick={props.room.onEditIdentity}
              {...hint(`You · ${props.room.identity.name}`, "click to change your name or colour")}
            >
              <span className="presencechip-ring">{initials(props.room.identity.name)}</span>
              You
            </button>
          )}
          {props.room.peers.length > 0 && <TogetherButton room={props.room} />}
        </div>
      )}
      <div className="topbar-actions" role="group" aria-label="Project">
        {props.room && (
          <ToolButton
            label="Invite"
            glyph={<InviteGlyph />}
            compact
            words="wide"
            onClick={props.room.onInvite}
            hintKeys="copies this project's private link"
          />
        )}
        <ExportMenu
          busy={props.exporting}
          what={props.mode === "song" ? "the song" : "this pattern"}
          empty={props.mode === "song" ? props.songEmpty : !pattern}
          items={[
            { label: "Export WAV", run: props.onExport, keys: "a stereo WAV of one pass", needsMusic: true },
            { label: "Export stems", run: props.onExportStems, keys: "one WAV per channel, in a zip", needsMusic: true },
            { label: "Export MIDI", run: props.onExportMidi, keys: "one track per channel", needsMusic: true },
            { label: "Save project file", run: props.onBackup, keys: "Ctrl+S · a .dawble file with the project and its samples" },
            { label: "Open project file…", run: props.onOpenFile, keys: "Ctrl+O · opens a .dawble file as a new shared project" },
            { label: "Import MIDI", run: props.onImportMidi, keys: "each track becomes a channel in this pattern" },
            ...(props.onBackups ? [{ label: "Backups…", run: props.onBackups, keys: "the server's hourly and daily backups · restore one" }] : []),
          ]}
        />
        <FullscreenButton />
        <ThemeMenu onResetLayout={props.onResetLayout} />
        {props.room && (
          <ToolButton
            label="Leave"
            glyph={<LeaveGlyph />}
            compact
            words="wider"
            onClick={() => location.assign("/")}
            hintKeys="back to the start page · the project stays saved and listed there"
          />
        )}
      </div>
    </header>
  );
}

const initials = (name: string) =>
  name
    .split(/\s+/)
    .map((w) => w[0] ?? "")
    .join("")
    .slice(0, 2)
    .toUpperCase();

function LivePosition({ patternId }: { patternId: string | null }) {
  const [tick, setTick] = useState(0);
  usePlayheadFrame(patternId, (t) => {
    const next = t === null ? 0 : Math.floor(t);
    setTick((prev) => (prev === next ? prev : next));
  });
  return <PositionReadout tick={tick} ppq={PPQ} />;
}

/**
 * Play together: asks the partner (one partner for now), shows that you're waiting, and stops it.
 * Your partner has to accept before anything is shared.
 */
function TogetherButton({ room }: { room: RoomBar }) {
  const { linked, asking, ask, end } = room.together;
  const partner = room.peers[0]!;
  if (linked)
    return (
      <ToolButton
        label="Playing together"
        glyph={<TogetherGlyph />}
        active
        onClick={end}
        hintKeys={`play, pause, stop and the playhead are shared with ${linked.presence.user.name} · click to stop`}
      />
    );
  if (asking)
    return (
      <ToolButton
        label={`Waiting for ${asking.presence.user.name}`}
        glyph={<TogetherGlyph />}
        onClick={end}
        hintKeys="they need to accept · click to withdraw"
      />
    );
  return (
    <ToolButton
      label="Play together"
      glyph={<TogetherGlyph />}
      onClick={() => ask(partner)}
      hintKeys={`asks ${partner.presence.user.name} to share play, pause, stop and the playhead`}
    />
  );
}

/** The Export menu: WAV, stems, MIDI, backup, and MIDI import (FL's File > Export). */
function ExportMenu(props: {
  busy: boolean;
  what: string;
  empty: boolean;
  items: { label: string; run: () => void; keys: string; needsMusic?: boolean }[];
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", key);
    ref.current?.querySelector<HTMLElement>("[role=menuitem]:not(:disabled)")?.focus();
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", key);
    };
  }, [open]);
  return (
    <div className="thememenu" ref={ref}>
      <button
        className="toolbtn"
        data-compact
        aria-label={props.busy ? "Exporting" : "Export"}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={props.busy}
        onClick={() => setOpen((o) => !o)}
        {...hint(props.busy ? "Exporting" : "Export", `WAV, stems, MIDI or a backup of ${props.what} · import MIDI`)}
      >
        <ExportGlyph />
        <span className="toolbtn-label" data-words="wide">
          Export
        </span>
        <MenuGlyph />
      </button>
      {open && (
        <div className="thememenu-list" role="menu" aria-label="Export">
          {props.items.map((item) => (
            <button
              key={item.label}
              role="menuitem"
              className="thememenu-item"
              disabled={item.needsMusic && props.empty}
              onClick={() => {
                setOpen(false);
                item.run();
              }}
              {...hint(item.label, item.keys)}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** The theme menu: Warm, Slate, Graphite, Midnight or Light, remembered on this browser. */
function ThemeMenu({ onResetLayout }: { onResetLayout: () => void }) {
  const theme = useTheme();
  const size = useUiSize();
  const highlights = usePartnerHighlights();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", key);
    ref.current?.querySelector<HTMLElement>("[aria-checked=true]")?.focus();
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", key);
    };
  }, [open]);
  const name = THEMES.find((t) => t.id === theme)?.name ?? "";
  return (
    <div className="thememenu" ref={ref}>
      <button
        className="toolbtn"
        data-compact
        aria-label="Theme"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        {...hint(`Theme · ${name}`, "colours, fonts and size · remembered on this browser")}
      >
        <ThemeGlyph />
        <span className="toolbtn-label" data-words="wider">
          Theme
        </span>
        <MenuGlyph />
      </button>
      {open && (
        <div className="thememenu-list" role="menu" aria-label="Theme">
          {THEMES.map((t) => (
            <button
              key={t.id}
              role="menuitemradio"
              aria-checked={t.id === theme}
              className="thememenu-item"
              onClick={() => {
                setTheme(t.id);
                setOpen(false);
              }}
            >
              <span className="thememenu-swatch" data-swatch={t.id} aria-hidden="true" />
              {t.name}
            </button>
          ))}
          <div className="thememenu-heading" role="presentation">
            Size
          </div>
          {UI_SIZES.map((sz) => (
            <button
              key={sz.id}
              role="menuitemradio"
              aria-checked={sz.id === size}
              className="thememenu-item"
              onClick={() => {
                setUiSize(sz.id);
                setOpen(false);
              }}
              {...hint(`Size · ${sz.name}`, `buttons, text and rows at ${Math.round(sz.scale * 100)} % · remembered on this browser`)}
            >
              {sz.name}
            </button>
          ))}
          <button
            role="menuitemcheckbox"
            aria-checked={highlights}
            className="thememenu-item"
            onClick={() => setPartnerHighlights(!highlights)}
            {...hint("Partners' highlights", "their selections, drags and pointers in the editors · their locks always show · this browser only")}
          >
            Partners' highlights
          </button>
          <button
            role="menuitem"
            className="thememenu-item"
            onClick={() => {
              onResetLayout();
              setOpen(false);
            }}
          >
            <RestoreGlyph />
            Reset layout
          </button>
        </div>
      )}
    </div>
  );
}

/** Browsers with prefixed full screen only (Safari on iPad). */
type FullscreenDoc = Document & {
  webkitFullscreenElement?: Element | null;
  webkitFullscreenEnabled?: boolean;
  webkitExitFullscreen?: () => void;
};
type FullscreenEl = HTMLElement & { webkitRequestFullscreen?: () => void };

/** Fills the screen with DAWble (no browser bars), and back. Hidden where the browser can't. */
function FullscreenButton() {
  const doc = document as FullscreenDoc;
  const current = () => Boolean(doc.fullscreenElement ?? doc.webkitFullscreenElement);
  const [on, setOn] = useState(current);
  useEffect(() => {
    const update = () => setOn(current());
    document.addEventListener("fullscreenchange", update);
    document.addEventListener("webkitfullscreenchange", update);
    return () => {
      document.removeEventListener("fullscreenchange", update);
      document.removeEventListener("webkitfullscreenchange", update);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!(doc.fullscreenEnabled || doc.webkitFullscreenEnabled)) return null;
  const toggle = () => {
    if (current()) {
      if (doc.exitFullscreen) void doc.exitFullscreen();
      else doc.webkitExitFullscreen?.();
      return;
    }
    const el = document.documentElement as FullscreenEl;
    if (el.requestFullscreen) void el.requestFullscreen();
    else el.webkitRequestFullscreen?.();
  };
  return (
    <ToolButton
      label="Full screen"
      glyph={on ? <ExitFullscreenGlyph /> : <FullscreenGlyph />}
      compact
      words="wider"
      active={on}
      onClick={toggle}
      hintKeys={on ? "click or Esc to leave full screen" : "fills the screen with DAWble, without the browser's bars"}
    />
  );
}
