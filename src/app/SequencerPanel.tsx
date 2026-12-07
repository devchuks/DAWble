/**
 * The Sequencer (FL Studio's channel rack): one row per channel, in the shared order. Add a
 * channel with the button under the rows; right-click a channel's name to rename, move, delete
 * it, fill steps, or open its settings (volume, pan, tuning, colour, instrument).
 */
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { WindowButtons, type WindowControls } from "./PanelSlot";
import {
  CHANNEL_LIMITS,
  CHANNEL_NAME_MAX,
  INSERTS,
  INSTRUMENTS,
  ROOT_PITCH,
  STEP_TICKS,
  type ChannelIndex,
  type ChannelInfo,
  type ChannelSettings,
  type LengthSteps,
} from "../../shared/schema";
import { Knob } from "../ui/Knob";
import { ChannelSettingsPopup, formatPan, formatVol, type ChannelPatch } from "./ChannelSettingsPopup";
import { liveChannels, type NoteEntry, type PatternSnapshot } from "../../shared/doc";
import type { Commands } from "../../shared/commands";
import { StepRow } from "../ui/StepRow";
import { MuteLight } from "../ui/MuteLight";
import { ToolButton, TransportButton } from "../ui/ToolButton";
import { PlayGlyph, PlusGlyph, SoundGlyph } from "../ui/icons";
import { Menu, type MenuItem } from "../ui/Menu";
import { hint } from "../ui/hint";
import { useQuantisedTick, type SongPlacement } from "./playback";
import type { Peer, PresenceClient } from "../collab/presence";
import { isSampleDrag, samplesFromDrop, statusText, useSampleStatus } from "../samples/import";
import { autoTarget } from "../../shared/automation";
import { useCursorOverlay } from "../ui/PartnerCursor";
import { seqPointToClient, seqPointerAt } from "./seqPointer";

interface SequencerPanelProps {
  layoutRevision: number;
  pattern: PatternSnapshot | undefined;
  commands: Commands;
  channel: ChannelIndex;
  onChannel: (ch: ChannelIndex) => void;
  onOpenPianoRoll: (ch: ChannelIndex) => void;
  muted: ReadonlySet<number>;
  solo: number | null;
  onMute: (ch: number) => void;
  onSolo: (ch: number) => void;
  /** Float/Dock and Maximise. */
  win: WindowControls;
  peers: readonly Peer[];
  /** Where to publish the step under your pointer; absent for a device project. */
  presence?: PresenceClient;
  /** Every channel (deleted ones flagged), with any local knob preview applied. */
  channels: readonly ChannelInfo[];
  /** Sample names by id (the project's sample list). */
  sampleNames: ReadonlyMap<string, string>;
  /** A knob is being turned (null when it ends): heard here before the one shared edit. */
  onChannelPreview: (ch: ChannelIndex, patch: ChannelPatch | null) => void;
  onChannelCommit: (ch: ChannelIndex, patch: Partial<ChannelSettings>) => void;
  /** Deletes a channel and offers Restore (Studio says what happened). */
  onDeleteChannel: (ch: ChannelIndex) => void;
  /** This pattern's clips in the Arrangement, so the step highlight follows the song. */
  song?: SongPlacement;
  /** Right-click on a knob: offer "Create automation clip" for it (target, value 0–1). */
  onAutomate: (at: { x: number; y: number }, target: string, value: number) => void;
  /** The project's swing (0–100 %), with any local knob preview. */
  swing: number;
  onSwingPreview: (v: number | null) => void;
  /** The Play button by the title: plays this pattern (Pattern mode); pressed again, pauses. */
  onPlayPattern: () => void;
  playingPattern: boolean;
}

const LENGTHS: [LengthSteps, string][] = [
  [16, "1 bar"],
  [32, "2 bars"],
  [64, "4 bars"],
  [128, "8 bars"],
  [256, "16 bars"],
];

export const NAME_WIDTH_KEY = "dawble:sequencer:nameWidth";
export const NAME_WIDTH_DEFAULT = 80;
const NAME_WIDTH_MIN = 56;
const NAME_WIDTH_MAX = 440;
const clampNameWidth = (width: number) => Math.round(Math.min(NAME_WIDTH_MAX, Math.max(NAME_WIDTH_MIN, width)));
function readNameWidth() {
  try {
    const raw = localStorage.getItem(NAME_WIDTH_KEY);
    return raw !== null && Number.isFinite(Number(raw)) ? clampNameWidth(Number(raw)) : NAME_WIDTH_DEFAULT;
  } catch {
    return NAME_WIDTH_DEFAULT;
  }
}

export function SequencerPanel(props: SequencerPanelProps) {
  const { pattern, commands, channel } = props;
  const current = useQuantisedTick(pattern?.id ?? null, STEP_TICKS, props.song);
  const [addMenu, setAddMenu] = useState<{ x: number; y: number } | null>(null);
  const addRef = useRef<HTMLDivElement>(null);
  const [addDropping, setAddDropping] = useState(false);
  const live = liveChannels(props.channels);
  // Partners' pointers over the rows, on the same step of the same channel.
  const sectionRef = useRef<HTMLElement>(null);
  const rowsRef = useRef<HTMLDivElement>(null);
  const [nameWidth, setNameWidth] = useState(readNameWidth);
  const nameDrag = useRef<{ pointer: number; x: number; width: number } | null>(null);
  useLayoutEffect(() => {
    nameDrag.current = null;
    setNameWidth(readNameWidth());
  }, [props.layoutRevision]);
  const saveNameWidth = (width: number) => {
    rowsRef.current?.style.setProperty("--seq-name-width", `${width}px`);
    setNameWidth(width);
    try {
      localStorage.setItem(NAME_WIDTH_KEY, String(width));
    } catch {
      // Storage unavailable.
    }
  };
  const nameGrip = (target: EventTarget) => target instanceof Element ? target.closest(".seqrow-name-grip") : null;
  const patternId = pattern?.id ?? null;
  const cursorSpots = useCallback(() => {
    const rows = rowsRef.current;
    if (!rows || !patternId) return [];
    return props.peers.flatMap((p) => {
      const c = p.presence.pointer;
      if (c?.panel !== "sequencer" || c.ch === null || c.patternId !== patternId) return [];
      const at = seqPointToClient(rows, c.ch, c.x, c.y);
      return at ? [{ key: p.clientId, name: p.presence.user.name, color: `var(--${p.color})`, ...at }] : [];
    });
  }, [props.peers, patternId]);
  useCursorOverlay(sectionRef, rowsRef, cursorSpots);
  return (
    <section className="panel sequencer" aria-label="Sequencer" ref={sectionRef}>
      <div className="panel-head">
        <h2>Sequencer</h2>
        <TransportButton
          label={props.playingPattern ? "Pause pattern" : "Play pattern"}
          glyph={<PlayGlyph />}
          active={props.playingPattern}
          onClick={props.onPlayPattern}
        />
        {pattern && <span className="panel-sub">{pattern.name}</span>}
        <span className="panel-spacer" />
        <span className="sequencer-swing" {...hint(`Swing ${props.swing}%`, "plays every second 16th later · the whole project · the notes don't move")}>
          <Knob
            label="Swing"
            value={props.swing}
            min={0}
            max={100}
            defaultValue={0}
            format={(v) => `${v}%`}
            size={26}
            onPreview={props.onSwingPreview}
            onCommit={(v) => commands.setSwing(v)}
          />
        </span>
        {pattern && (
          <label className="pianoroll-snap" {...hint(`Pattern length · ${LENGTHS.find(([s]) => s === pattern.lengthSteps)?.[1]}`, "notes past the end are kept, not deleted")}>
            <select
              aria-label="Pattern length"
              value={pattern.lengthSteps}
              onChange={(e) => commands.setPatternLength(pattern.id, Number(e.target.value) as LengthSteps)}
            >
              {LENGTHS.map(([steps, label]) => (
                <option key={steps} value={steps}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        )}
        <WindowButtons win={props.win} shortcut="Alt+2" />
      </div>
      <div
        className="sequencer-rows"
        ref={rowsRef}
        style={{ "--seq-name-width": `${nameWidth}px` } as CSSProperties}
        onPointerDown={(e) => {
          const grip = nameGrip(e.target);
          if (e.button !== 0 || !grip) return;
          grip.setPointerCapture(e.pointerId);
          nameDrag.current = { pointer: e.pointerId, x: e.clientX, width: nameWidth };
        }}
        onPointerMove={(e) => {
          const drag = nameDrag.current;
          if (drag?.pointer === e.pointerId) {
            const width = clampNameWidth(drag.width + e.clientX - drag.x);
            e.currentTarget.style.setProperty("--seq-name-width", `${e.buttons ? width : nameWidth}px`);
            if (!e.buttons) nameDrag.current = null;
            return;
          }
          if (!props.presence) return;
          const at = seqPointerAt(e.target instanceof Element ? e.target : null, e.clientX, e.clientY);
          props.presence.setPointer(at && pattern ? { panel: "sequencer", x: at.x, y: at.y, ch: at.ch, patternId: pattern.id } : null);
        }}
        onPointerUp={(e) => {
          const drag = nameDrag.current;
          if (drag?.pointer !== e.pointerId) return;
          nameDrag.current = null;
          saveNameWidth(clampNameWidth(drag.width + e.clientX - drag.x));
        }}
        onLostPointerCapture={(e) => {
          if (nameDrag.current?.pointer !== e.pointerId) return;
          nameDrag.current = null;
          e.currentTarget.style.setProperty("--seq-name-width", `${nameWidth}px`);
        }}
        onDoubleClick={(e) => {
          if (nameGrip(e.target)) saveNameWidth(NAME_WIDTH_DEFAULT);
        }}
        onKeyDown={(e) => {
          if (!nameGrip(e.target)) return;
          const width = e.key === "Home" ? NAME_WIDTH_DEFAULT
            : e.key === "ArrowLeft" ? clampNameWidth(nameWidth - 8)
            : e.key === "ArrowRight" ? clampNameWidth(nameWidth + 8)
            : null;
          if (width === null) return;
          e.preventDefault();
          e.stopPropagation();
          saveNameWidth(width);
        }}
        onPointerLeave={() => props.presence?.setPointer(null)}
      >
        {pattern ? (
          <>
            {live.map((c, i) => (
              <ChannelRow
                key={c.ch}
                info={c}
                first={i === 0}
                last={i === live.length - 1}
                only={live.length === 1}
                pattern={pattern}
                current={current}
                selected={c.ch === channel}
                muted={props.muted.has(c.ch)}
                soloed={props.solo === c.ch}
                silenced={props.solo !== null && props.solo !== c.ch}
                onSelect={props.onChannel}
                onOpenPianoRoll={props.onOpenPianoRoll}
                onMute={props.onMute}
                onSolo={props.onSolo}
                commands={commands}
                partner={props.peers.find((p) => p.presence.view.patternId === pattern.id && p.presence.view.ch === c.ch)}
                marks={stepMarks(props.peers, pattern.id, c.ch)}
                presence={props.presence}
                onChannelPreview={props.onChannelPreview}
                onChannelCommit={props.onChannelCommit}
                onDelete={props.onDeleteChannel}
                sampleName={c.sample ? props.sampleNames.get(c.sample) : undefined}
                onAutomate={props.onAutomate}
              />
            ))}
            <div
              className="sequencer-add"
              ref={addRef}
              data-dropping={addDropping || undefined}
              // FL: drop samples below the channels to add a Sampler channel for each.
              onDragOver={(e) => {
                if (!isSampleDrag(e.dataTransfer)) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = "copy";
                setAddDropping(true);
              }}
              onDragLeave={() => setAddDropping(false)}
              onDrop={async (e) => {
                if (!isSampleDrag(e.dataTransfer)) return;
                e.preventDefault();
                setAddDropping(false);
                const list = await samplesFromDrop(e.dataTransfer);
                let after = live.at(-1)?.ch;
                for (const sample of list) {
                  const ch = commands.addSamplerChannel(sample, after);
                  if (ch !== null) after = ch;
                }
                if (after !== undefined && list.length) props.onChannel(after);
              }}
            >
              <ToolButton
                label="Add channel"
                glyph={<PlusGlyph />}
                onClick={() => {
                  const r = addRef.current!.getBoundingClientRect();
                  setAddMenu({ x: r.left, y: r.bottom + 2 });
                }}
                hintKeys="adds a channel with the instrument you pick · shared with your partner"
              />
              {addMenu && (
                <Menu
                  x={addMenu.x}
                  y={addMenu.y}
                  onClose={() => setAddMenu(null)}
                  items={INSTRUMENTS.map((inst) => ({
                    label: inst.name,
                    run: () => {
                      const ch = commands.addChannel(inst.id);
                      if (ch !== null) props.onChannel(ch);
                    },
                  }))}
                />
              )}
            </div>
          </>
        ) : (
          <p className="panel-empty">No pattern selected.</p>
        )}
      </div>
    </section>
  );
}

interface ChannelRowProps {
  info: ChannelInfo;
  first: boolean;
  last: boolean;
  /** The only channel left: it can't be deleted. */
  only: boolean;
  pattern: PatternSnapshot;
  current: number | null;
  selected: boolean;
  muted: boolean;
  soloed: boolean;
  silenced: boolean;
  onSelect: (ch: ChannelIndex) => void;
  onOpenPianoRoll: (ch: ChannelIndex) => void;
  onMute: (ch: number) => void;
  onSolo: (ch: number) => void;
  commands: Commands;
  /** A partner looking at this channel in this pattern. */
  partner: Peer | undefined;
  marks: ReadonlyMap<number, string> | undefined;
  presence: PresenceClient | undefined;
  onChannelPreview: (ch: ChannelIndex, patch: ChannelPatch | null) => void;
  onChannelCommit: (ch: ChannelIndex, patch: Partial<ChannelSettings>) => void;
  onDelete: (ch: ChannelIndex) => void;
  /** The sample's name, for a Sampler channel with a sample. */
  sampleName?: string;
  onAutomate: (at: { x: number; y: number }, target: string, value: number) => void;
}

/** Steps partners are pointing at in one channel row, as step → colour; undefined if none. */
function stepMarks(peers: readonly Peer[], patternId: string, ch: number) {
  let out: Map<number, string> | undefined;
  for (const p of peers) {
    const h = p.presence.hover;
    if (!h || h.patternId !== patternId || h.ch !== ch || h.pitch !== null) continue;
    (out ??= new Map()).set(Math.floor(h.tick / STEP_TICKS), `var(--${p.color})`);
  }
  return out;
}

const trackName = (n: number) => (n === 0 ? "Master" : `Insert ${n}`);

/**
 * FL's mixer track box left of the channel name: the insert the channel goes to ("---" is the
 * Master). Drag up or down, scroll, or use the arrow keys; one edit when you let go.
 */
function MixerTrackBox({ name, out, onChange }: { name: string; out: number; onChange: (n: number) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<{ y: number; from: number } | null>(null);
  const [draft, setDraft] = useState<number | null>(null);
  const shown = draft ?? out;
  const clampTrack = (n: number) => Math.max(0, Math.min(INSERTS, n));
  const now = useRef({ out, onChange });
  now.current = { out, onChange };
  // A native listener: React's wheel handlers are passive, so they can't stop the panel scrolling.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const { out: at, onChange: change } = now.current;
      const next = clampTrack(at + (e.deltaY < 0 ? 1 : -1));
      if (next !== at) change(next);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);
  return (
    <div
      ref={box}
      className="seqrow-out num"
      role="spinbutton"
      tabIndex={0}
      aria-label={`${name} mixer track`}
      aria-valuemin={0}
      aria-valuemax={INSERTS}
      aria-valuenow={shown}
      aria-valuetext={trackName(shown)}
      data-master={shown === 0 || undefined}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { y: e.clientY, from: out };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (d) setDraft(clampTrack(d.from + Math.round((d.y - e.clientY) / 8)));
      }}
      onPointerUp={() => {
        drag.current = null;
        if (draft !== null && draft !== out) onChange(draft);
        setDraft(null);
      }}
      onPointerCancel={() => {
        drag.current = null;
        setDraft(null);
      }}
      onKeyDown={(e) => {
        const step = e.key === "ArrowUp" ? 1 : e.key === "ArrowDown" ? -1 : 0;
        if (!step) return;
        e.preventDefault();
        e.stopPropagation();
        const next = clampTrack(out + step);
        if (next !== out) onChange(next);
      }}
      {...hint(`${name} · ${trackName(shown)}`, "drag up or down, or scroll, to route it to a mixer track")}
    >
      {shown === 0 ? "---" : shown}
    </div>
  );
}

/** FL-style "Fill each N steps": the channel is left with exactly every Nth step on. */
const FILLS = [1, 2, 4, 8] as const;

const ChannelRow = memo(function ChannelRow(props: ChannelRowProps) {
  const { info, pattern, selected, commands } = props;
  const ch = info.ch;
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [settingsAt, setSettingsAt] = useState<{ x: number; y: number } | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [dropping, setDropping] = useState(false);
  const status = statusText(useSampleStatus(info.instrument === "sampler" ? info.sample : null));
  const color = `var(--ch-${info.color})`;
  const notes = pattern.notes.filter((n) => n.note.ch === ch);
  const asSteps = notes.every((n) => isStepNote(n, info));
  const steps = Array.from({ length: pattern.lengthSteps }, (_, i) => notes.some((n) => n.note.tick === i * STEP_TICKS));
  return (
    <div
      className="seqrow"
      data-ch={ch}
      data-steps={pattern.lengthSteps}
      data-selected={selected || undefined}
      data-partner={props.partner ? true : undefined}
      data-dropping={dropping || undefined}
      // FL: drop a sample on a channel to load it (the channel becomes a Sampler).
      onDragOver={(e) => {
        if (!isSampleDrag(e.dataTransfer)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
        setDropping(true);
      }}
      onDragLeave={() => setDropping(false)}
      onDrop={async (e) => {
        if (!isSampleDrag(e.dataTransfer)) return;
        e.preventDefault();
        setDropping(false);
        const [sample] = await samplesFromDrop(e.dataTransfer);
        if (sample) commands.setChannelSample(ch, sample);
      }}
      style={
        {
          "--ch": color,
          "--person": props.partner ? `var(--${props.partner.color})` : undefined,
        } as CSSProperties
      }
      title={props.partner ? `${props.partner.presence.user.name} is on ${info.name}` : undefined}
    >
      <MuteLight
        name={info.name}
        color={color}
        muted={props.muted}
        soloed={props.soloed}
        silencedBySolo={props.silenced}
        onToggleMute={() => props.onMute(ch)}
        onToggleSolo={() => props.onSolo(ch)}
      />
      <Knob
        label={`${info.name} pan`}
        value={info.pan}
        min={CHANNEL_LIMITS.pan.min}
        max={CHANNEL_LIMITS.pan.max}
        defaultValue={CHANNEL_LIMITS.pan.def}
        format={formatPan}
        bipolar
        onPreview={(v) => props.onChannelPreview(ch, v === null ? null : { pan: v })}
        onCommit={(v) => props.onChannelCommit(ch, { pan: v })}
        onContextMenu={(e) => {
          e.preventDefault();
          props.onAutomate({ x: e.clientX, y: e.clientY }, autoTarget.channel(ch, "pan"), (info.pan + 100) / 200);
        }}
      />
      <Knob
        label={`${info.name} volume`}
        value={info.vol}
        min={CHANNEL_LIMITS.vol.min}
        max={CHANNEL_LIMITS.vol.max}
        defaultValue={CHANNEL_LIMITS.vol.def}
        format={formatVol}
        onPreview={(v) => props.onChannelPreview(ch, v === null ? null : { vol: v })}
        onCommit={(v) => props.onChannelCommit(ch, { vol: v })}
        onContextMenu={(e) => {
          e.preventDefault();
          props.onAutomate({ x: e.clientX, y: e.clientY }, autoTarget.channel(ch, "vol"), info.vol / CHANNEL_LIMITS.vol.max);
        }}
      />
      <MixerTrackBox name={info.name} out={info.out} onChange={(n) => commands.setChannelOut(ch, n)} />
      <div className="seqrow-name-slot">
        {renaming ? (
          <input
            className="seqrow-rename"
            aria-label={`Name of ${info.name}`}
            autoFocus
            maxLength={CHANNEL_NAME_MAX}
            defaultValue={info.name}
            onFocus={(e) => e.currentTarget.select()}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
              else if (e.key === "Escape") {
                e.currentTarget.dataset.cancel = "1";
                e.currentTarget.blur();
              }
              e.stopPropagation();
            }}
            onBlur={(e) => {
              if (!e.currentTarget.dataset.cancel) commands.renameChannel(ch, e.currentTarget.value);
              setRenaming(false);
            }}
          />
        ) : (
          <button
            className="seqrow-name"
            data-tip={info.name}
            data-tip-cut
            aria-pressed={selected}
            onClick={(e) => {
              props.onSelect(ch);
              if (info.audioClip) {
                const { right, top } = e.currentTarget.getBoundingClientRect();
                setSettingsAt({ x: right + 4, y: top });
              }
            }}
            onDoubleClick={() => { if (!info.audioClip) setRenaming(true); }}
            onContextMenu={(e) => {
              e.preventDefault();
              setMenu({ x: e.clientX, y: e.clientY });
            }}
            {...hint(
              `${info.name} · ${info.audioClip ? "Audio Clip" : `${notes.length} note${notes.length === 1 ? "" : "s"}`}${status ? ` · ${status}` : props.sampleName ? ` · ${props.sampleName}` : ""}`,
              info.audioClip
                ? "click for channel settings · right-click for more · drop a sample to replace it"
                : "click to edit in the Piano Roll · double-click to rename · right-click for more · drop a sample to load it",
            )}
          >
            {info.audioClip && <SoundGlyph className="seqrow-audio-icon" />}
            {info.name}
            {status && <span className="seqrow-status" aria-label={status} />}
          </button>
        )}
        <div
          className="seqrow-name-grip"
          role={props.first ? "separator" : undefined}
          aria-orientation={props.first ? "vertical" : undefined}
          aria-label={props.first ? "Resize channel names" : undefined}
          tabIndex={props.first ? 0 : undefined}
          {...hint("Channel name width", "drag to resize · double-click to reset")}
        />
      </div>
      {menu && (
        <Menu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[
            { label: "Channel settings…", run: () => setSettingsAt(menu) },
            { label: "Rename", run: () => setRenaming(true) },
            { label: "Move up", run: () => commands.moveChannel(ch, -1), disabled: props.first },
            { label: "Move down", run: () => commands.moveChannel(ch, 1), disabled: props.last },
            { label: "Delete channel", run: () => props.onDelete(ch), disabled: props.only },
            ...fillItems(asSteps, (every) =>
              commands.setSteps(
                pattern.id,
                ch,
                steps.map((_, step) => ({ step, on: step % every === 0 })),
              ),
            ),
          ]}
        />
      )}
      {settingsAt && (
        <ChannelSettingsPopup
          info={info}
          sampleName={props.sampleName}
          x={settingsAt.x}
          y={settingsAt.y}
          commands={commands}
          onPreview={(patch) => props.onChannelPreview(ch, patch)}
          onCommit={(patch) => props.onChannelCommit(ch, patch)}
          onClose={() => setSettingsAt(null)}
        />
      )}
      {asSteps ? (
        <StepRow
          name={info.name}
          color={color}
          steps={steps}
          current={props.current}
          onCommit={(changes) => commands.setSteps(pattern.id, ch, changes)}
          velocities={steps.map((on, i) => (on ? (notes.find((n) => n.note.tick === i * STEP_TICKS)?.note.vel ?? null) : null))}
          onVelocity={(step, vel) => {
            const n = notes.find((x) => x.note.tick === step * STEP_TICKS);
            if (n) commands.updateNotes(pattern.id, [{ id: n.id, patch: { vel } }], "Change velocity of");
          }}
          marks={props.marks}
          onHoverStep={(step) =>
            props.presence?.setHover(
              step === null ? null : { patternId: pattern.id, ch, tick: step * STEP_TICKS, pitch: null },
            )
          }
        />
      ) : (
        <NotePreview
          name={info.name}
          notes={notes}
          lengthSteps={pattern.lengthSteps}
          current={props.current}
          onOpen={() => props.onOpenPianoRoll(ch)}
        />
      )}
    </div>
  );
});

/**
 * Fill replaces the channel's steps, so it's only offered on a step row: on a channel with
 * Piano Roll notes it would delete melodic notes that start on a step.
 */
function fillItems(asSteps: boolean, fill: (every: number) => void): MenuItem[] {
  if (!asSteps) return [{ label: "Fill: channel has Piano Roll notes", run: () => {}, disabled: true }];
  return FILLS.map((every) => ({
    label: `Fill each ${every} step${every === 1 ? "" : "s"}`,
    run: () => fill(every),
  }));
}

/**
 * A note can be shown as a step if it starts on a step; melodic channels also need the default
 * pitch and a one-step length. Anything else shows the channel as a note preview instead.
 */
function isStepNote({ note }: NoteEntry, info: ChannelInfo) {
  if (note.tick % STEP_TICKS !== 0) return false;
  if (info.instrument === "kick" || info.instrument === "clap" || info.instrument === "hat") return true;
  return note.pitch === ROOT_PITCH && note.len === STEP_TICKS;
}

/** Read-only strip of a channel's notes with real pitches; click to edit in the Piano Roll. */
function NotePreview(props: {
  name: string;
  notes: readonly NoteEntry[];
  lengthSteps: number;
  current: number | null;
  onOpen: () => void;
}) {
  const loop = props.lengthSteps * STEP_TICKS;
  const visible = props.notes.filter((n) => n.note.tick < loop);
  const pitches = visible.map((n) => n.note.pitch);
  const lo = Math.min(...pitches, 127);
  const span = Math.max(12, Math.max(...pitches, 0) - lo);
  const width = `calc(${props.lengthSteps} * (var(--step-w) + var(--step-gap)) + ${props.lengthSteps / 4 - 1} * (var(--group-gap) - var(--step-gap)) - var(--step-gap))`;
  return (
    <button
      type="button"
      className="notepreview"
      aria-label={`Open Piano Roll for ${props.name}`}
      style={{ width }}
      onClick={props.onOpen}
      {...hint(`${props.name} · ${visible.length} notes`, "click to edit in the Piano Roll")}
    >
      {visible.map(({ id, note }) => (
        <i
          key={id}
          style={{
            left: `${(note.tick / loop) * 100}%`,
            width: `${(Math.min(note.len, loop - note.tick) / loop) * 100}%`,
            bottom: `${((note.pitch - lo) / span) * 80 + 6}%`,
          }}
        />
      ))}
      {props.current !== null && (
        <span className="notepreview-head" style={{ left: `${(props.current / props.lengthSteps) * 100}%` }} />
      )}
    </button>
  );
}
