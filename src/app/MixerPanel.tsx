/**
 * The Mixer (FL Studio's Mixer): the master and 16 insert tracks, each with a level wave, fader,
 * pan, mute and solo; the selected track's effect slots and sends on the right. Settings are
 * shared and each change is one edit; mute and solo are this screen's only, like channels'.
 */
import { memo, useCallback, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { EFFECT_SPECS, deviceSpec, formatParam, paramFromUnit, paramToUnit, readParam, type ParamSpec } from "../../shared/devices";
import { FX_SLOTS, INSERTS, MIXER_LIMITS, type ChannelInfo, type MixerTrack } from "../../shared/schema";
import type { Commands } from "../../shared/commands";
import { engine } from "../audio/engine";
import { Knob } from "../ui/Knob";
import { hint } from "../ui/hint";
import { WindowButtons, type WindowControls } from "./PanelSlot";
import { formatPan } from "./ChannelSettingsPopup";
import { autoTarget, EFFECT_AUTOMATABLE } from "../../shared/automation";
import type { Peer, PresenceClient } from "../collab/presence";
import { useCursorOverlay } from "../ui/PartnerCursor";
import { EffectDisplay, effectColor } from "./EffectDisplay";
import { EFFECT_PRESETS, matchingPreset, presetValues } from "../../shared/effectPresets";
import { CloseGlyph } from "../ui/icons";
import { ToolButton } from "../ui/ToolButton";
import { MetersGlyph, WaveformGlyph } from "../ui/icons";

const UNIT = 1000;
const formatVol = (v: number) => `${v}%`;

/** A vertical fader, 0–125 %: drag (Shift for fine), arrow keys, double-click for 100 %. */
function Fader(props: {
  label: string;
  value: number;
  onPreview: (v: number | null) => void;
  onCommit: (v: number) => void;
  onContextMenu?: (e: { clientX: number; clientY: number; preventDefault(): void }) => void;
}) {
  const { min, max, def } = MIXER_LIMITS.vol;
  const drag = useRef<{ pointerId: number; y: number; raw: number; value: number } | null>(null);
  const [draft, setDraft] = useState<number | null>(null);
  const shown = draft ?? props.value;
  const set = (v: number) => {
    const next = Math.round(Math.min(max, Math.max(min, v)));
    setDraft(next);
    props.onPreview(next);
    return next;
  };
  const end = (v: number | null) => {
    setDraft(null);
    props.onPreview(null);
    if (v !== null && v !== props.value) props.onCommit(v);
  };
  const finishDrag = (pointerId: number, commit: boolean) => {
    const d = drag.current;
    if (d?.pointerId !== pointerId) return;
    drag.current = null;
    end(commit ? d.value : null);
  };
  return (
    <div
      className="fader"
      role="slider"
      tabIndex={0}
      aria-label={props.label}
      aria-orientation="vertical"
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={shown}
      aria-valuetext={formatVol(shown)}
      style={{ "--fader": `${(shown / max) * 100}%` } as CSSProperties}
      onPointerDown={(e: PointerEvent<HTMLDivElement>) => {
        if (e.button !== 0 || drag.current) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { pointerId: e.pointerId, y: e.clientY, raw: props.value, value: props.value };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (d?.pointerId !== e.pointerId) return;
        if (e.pointerType === "mouse" && e.buttons === 0) {
          finishDrag(e.pointerId, false);
          return;
        }
        d.raw = Math.min(max, Math.max(min, d.raw + ((d.y - e.clientY) / (e.shiftKey ? 400 : 100)) * (max - min) * 0.5));
        d.y = e.clientY;
        d.value = set(d.raw);
      }}
      onPointerUp={(e) => finishDrag(e.pointerId, true)}
      onPointerCancel={(e) => finishDrag(e.pointerId, false)}
      onLostPointerCapture={(e) => finishDrag(e.pointerId, false)}
      onDoubleClick={() => end(def)}
      onContextMenu={props.onContextMenu}
      onKeyDown={(e: KeyboardEvent) => {
        const step = e.shiftKey ? 1 : 5;
        if (e.key === "ArrowUp" || e.key === "ArrowRight") end(set(shown + step));
        else if (e.key === "ArrowDown" || e.key === "ArrowLeft") end(set(shown - step));
        else return;
        e.preventDefault();
        e.stopPropagation();
      }}
      {...hint(`${props.label} · ${formatVol(shown)}`, "drag · Shift for fine · double-click for 100 %")}
    >
      <span className="fader-cap" />
    </div>
  );
}

/** Level (0–1 peak) to the wave's width (0–1): -48 dB to 0 dB, as the dB scale. */
const levelWidth = (level: number) => (level > 0 ? Math.max(0, Math.min(1, (20 * Math.log10(level) + 48) / 48)) : 0);

export type LevelDisplay = "wave" | "meters";
const DISPLAY_KEY = "dawble:mixer-display";
function storedDisplay(): LevelDisplay {
  try {
    return localStorage.getItem(DISPLAY_KEY) === "meters" ? "meters" : "wave";
  } catch {
    return "wave";
  }
}

/** Peak hold: a meter's peak line stays this long, then falls this fast (fraction a frame). */
const HOLD_FRAMES = 60;
const FALL = 0.012;

/**
 * Each track's level at the top of its strip, read from the engine every frame while the panel is
 * on screen, drawn one of two ways (FL lets you switch):
 * - wave: a scrolling waveform, the newest level at the bottom and older ones moving up; the left
 *   side's level grows to the left of the centre, the right side's to the right;
 * - meters: two segmented peak meters, left and right (green to yellow to red), each with a peak
 *   line that holds, then falls.
 * Both on the same -48 to 0 dB scale, in the strip's colour (the wave) and red at 0 dB.
 */
function useLevels(count: number, display: LevelDisplay) {
  const refs = useRef<(HTMLCanvasElement | null)[]>([]);
  const mode = useRef(display);
  mode.current = display;
  useEffect(() => {
    let frame = 0;
    let n = 0;
    let drawn: LevelDisplay | null = null;
    const peaks = Array.from({ length: count * 2 }, () => ({ at: 0, held: 0 }));
    type Colours = { fill: string; hot: string; low: string; mid: string; off: string };
    const colours = new Map<HTMLCanvasElement, Colours>();
    /** Frames drawn in a row with nothing playing and every level at zero. */
    let silentFrames = 0;
    let idle = 0;
    const tick = () => {
      const levels = engine.levels();
      const now = mode.current;
      const switched = drawn !== now;
      drawn = now;
      n++;
      // Quiet (stopped, every level at zero, the waves scrolled away and the peaks fallen): check
      // four times a second instead of drawing every frame (cross-check finding 28).
      const silent = !engine.playing && levels.every(([l, r]) => l === 0 && r === 0) && peaks.every((p) => p.at === 0);
      silentFrames = silent ? silentFrames + 1 : 0;
      if (silentFrames > 400 && !switched) {
        idle = window.setTimeout(() => (frame = requestAnimationFrame(tick)), 250);
        return;
      }
      for (let t = 0; t < count; t++) {
        const c = refs.current[t];
        // Not on screen (a closed floating Mixer keeps its size, hidden): nothing to draw.
        if (!c || !c.clientWidth || !c.clientHeight || c.closest("[data-hidden]")) continue;
        const dpr = window.devicePixelRatio || 1;
        const w = Math.round(c.clientWidth * dpr);
        const h = Math.round(c.clientHeight * dpr);
        const ctx = c.getContext("2d")!;
        if (c.width !== w || c.height !== h) {
          c.width = w;
          c.height = h;
        } else if (switched) ctx.clearRect(0, 0, w, h);
        // Colours follow the theme and the channel routed here: read again twice a second.
        if (!colours.has(c) || n % 30 === 0) {
          const css = getComputedStyle(c);
          const v = (name: string) => css.getPropertyValue(name).trim();
          colours.set(c, { fill: v("--wave"), hot: v("--meter-high"), low: v("--meter-low"), mid: v("--meter-mid"), off: v("--n3") });
        }
        const col = colours.get(c)!;
        const [left, right, rmsLeft = 0, rmsRight = 0] = levels[t] ?? [0, 0, 0, 0];
        // Over 0 dB: the strip's clip light comes on and stays on until clicked.
        if (left >= 1 || right >= 1) c.parentElement?.querySelector<HTMLElement>(".mixer-clip")?.setAttribute("data-on", "");
        if (now === "wave") {
          const step = Math.max(1, Math.round(dpr));
          ctx.globalCompositeOperation = "copy";
          ctx.drawImage(c, 0, -step);
          ctx.globalCompositeOperation = "source-over";
          const l = (levelWidth(left) * w) / 2;
          const r = (levelWidth(right) * w) / 2;
          ctx.fillStyle = left >= 1 ? col.hot : col.fill;
          if (l > 0) ctx.fillRect(w / 2 - l, h - step, l, step);
          ctx.fillStyle = right >= 1 ? col.hot : col.fill;
          if (r > 0) ctx.fillRect(w / 2, h - step, r, step);
          continue;
        }
        // Two peak meters, left and right: segments from the bottom, lit up to the level; a peak
        // line above each.
        ctx.clearRect(0, 0, w, h);
        const seg = Math.max(2, Math.round(3 * dpr));
        const gap = Math.max(1, Math.round(dpr));
        const barW = Math.round(w * 0.22);
        const pad = Math.round(4 * dpr);
        const span = h - pad * 2;
        [left, right].forEach((level, side) => {
          const width = levelWidth(level);
          // The average (RMS) level: lit fully; between it and the peak, dimmer.
          const average = levelWidth(side === 0 ? rmsLeft : rmsRight);
          const peak = peaks[t * 2 + side]!;
          if (width >= peak.at) {
            peak.at = width;
            peak.held = HOLD_FRAMES;
          } else if (peak.held > 0) peak.held--;
          else peak.at = Math.max(width, peak.at - FALL);
          const x = side === 0 ? Math.round(w / 2 - gap - barW) : Math.round(w / 2 + gap);
          for (let y = 0; y + seg <= span; y += seg + gap) {
            const at = (y + seg) / span; // 0 bottom … 1 top
            ctx.fillStyle = at > width ? col.off : at > 0.92 ? col.hot : at > 0.72 ? col.mid : col.low;
            ctx.globalAlpha = at > width || at <= average ? 1 : 0.55;
            ctx.fillRect(x, h - pad - y - seg, barW, seg);
            ctx.globalAlpha = 1;
          }
          if (peak.at > 0) {
            ctx.fillStyle = peak.at > 0.92 ? col.hot : col.mid;
            ctx.fillRect(x, h - pad - Math.round(peak.at * span) - gap, barW, Math.max(1, gap * 2));
          }
        });
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(idle);
    };
  }, [count]);
  return refs;
}

const formatSep = (v: number) => (v === 0 ? "Stereo as it comes" : v === -100 ? "Mono" : v < 0 ? `${-v} % narrower` : `${v} % wider`);

/** Fader gain is (vol / 100)², so a dB value sits at vol = 100 · 10^(dB / 40) on the 0–125 travel. */
const faderPosOfDb = (db: number) => (100 * 10 ** (db / 40)) / MIXER_LIMITS.vol.max;
/** The dB scale left of the strips (FL's), from the top of the fader travel down. */
const DB_MARKS = [3.9, 0, -3, -6, -12, -24, -48] as const;

/**
 * FL's routing arrow at the foot of each strip: does the selected track go to this one? Every
 * insert goes to the Master; sends only go to higher inserts, so lower ones get no arrow.
 */
function RouteArrow({ from, to, onSend }: { from: MixerTrack; to: MixerTrack; onSend: (on: boolean) => void }) {
  if (from.n === to.n || from.n === 0 || (to.n > 0 && to.n < from.n)) return <span className="mixer-route" data-none />;
  if (to.n === 0)
    return (
      <span className="mixer-route" data-on {...hint(`${from.name} goes to Master`, "every insert does")}>
        <RouteGlyph />
      </span>
    );
  const level = from.sends[to.n] ?? 0;
  return (
    <button
      className="mixer-route"
      data-on={level > 0 || undefined}
      aria-pressed={level > 0}
      aria-label={`Send ${from.name} to ${to.name}`}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={() => onSend(level === 0)}
      {...hint(`${from.name} to ${to.name}${level > 0 ? ` · ${level} %` : ""}`, level > 0 ? "click to remove the send" : "click to send it here at 100 %")}
    >
      <RouteGlyph />
    </button>
  );
}

const RouteGlyph = () => (
  <svg width="10" height="8" viewBox="0 0 10 8" aria-hidden="true">
    <path d="M1 1 L5 6 L9 1" />
  </svg>
);

interface Props {
  tracks: readonly MixerTrack[];
  channels: readonly ChannelInfo[];
  commands: Commands;
  win: WindowControls;
  muted: ReadonlySet<number>;
  solo: number | null;
  onMute: (n: number) => void;
  onSolo: (n: number) => void;
  /** A fader or knob is moving (null when it ends): heard before the one shared edit. */
  onPreview: (n: number, patch: { vol?: number; pan?: number; sep?: number } | null) => void;
  /** Right-click on a control: offer "Create automation clip" for it (target, value 0–1). */
  onAutomate: (at: { x: number; y: number }, target: string, value: number) => void;
  peers?: readonly Peer[];
  presence?: PresenceClient;
  /** The project's tempo, for the delay's picture. */
  bpm: number;
}

/** A pointer over the strips: strip n + how far across it, and 0–1 down it (shared/presence.ts). */
function stripPointerAt(target: Element | null, clientX: number, clientY: number) {
  const strip = target?.closest<HTMLElement>("[data-strip]");
  if (!strip) return null;
  const r = strip.getBoundingClientRect();
  return { x: Number(strip.dataset.strip) + (clientX - r.left) / r.width, y: (clientY - r.top) / r.height };
}

export const MixerPanel = memo(function MixerPanel(props: Props) {
  const { tracks, commands } = props;
  const [selected, setSelected] = useState(1);
  const [renaming, setRenaming] = useState<number | null>(null);
  const [display, setDisplay] = useState<LevelDisplay>(storedDisplay);
  const pickDisplay = (next: LevelDisplay) => {
    setDisplay(next);
    try {
      localStorage.setItem(DISPLAY_KEY, next);
    } catch {
      // Not remembered (private window): it still switches.
    }
  };
  const waves = useLevels(tracks.length, display);
  const sel = tracks[selected] ?? tracks[0]!;
  // Partners' pointers, on the same strip whatever the panel's width.
  const sectionRef = useRef<HTMLElement>(null);
  const stripsRef = useRef<HTMLDivElement>(null);
  const cursorSpots = useCallback(() => {
    const strips = stripsRef.current;
    if (!strips) return [];
    return (props.peers ?? []).flatMap((p) => {
      const c = p.presence.pointer;
      if (c?.panel !== "mixer") return [];
      const n = Math.min(Math.floor(c.x), INSERTS);
      const strip = strips.querySelector<HTMLElement>(`[data-strip="${n}"]`);
      if (!strip) return [];
      const r = strip.getBoundingClientRect();
      return [{ key: p.clientId, name: p.presence.user.name, color: `var(--${p.color})`, clientX: r.left + (c.x - n) * r.width, clientY: r.top + c.y * r.height }];
    });
  }, [props.peers]);
  useCursorOverlay(sectionRef, stripsRef, cursorSpots);
  const routedChannels = (n: number) => props.channels.filter((c) => c.deleted === null && c.out === n);

  return (
    <section className="panel mixer" aria-label="Mixer" ref={sectionRef}>
      <div className="panel-head">
        <h2>Mixer</h2>
        <span className="panel-sub">{sel.name}</span>
        <span className="panel-spacer" />
        <div className="mixer-display" role="group" aria-label="Level display">
          <ToolButton label="Waveform" glyph={<WaveformGlyph />} compact active={display === "wave"} onClick={() => pickDisplay("wave")} hintKeys="level display: a scrolling waveform" />
          <ToolButton label="Peak meters" glyph={<MetersGlyph />} compact active={display === "meters"} onClick={() => pickDisplay("meters")} hintKeys="level display: peak meters" />
        </div>
        <WindowButtons win={props.win} shortcut="Alt+5" />
      </div>
      <div className="mixer-body">
        <div
          className="mixer-strips"
          role="list"
          aria-label="Mixer tracks"
          ref={stripsRef}
          onPointerMove={(e) => {
            if (!props.presence) return;
            const at = stripPointerAt(e.target instanceof Element ? e.target : null, e.clientX, e.clientY);
            props.presence.setPointer(at ? { panel: "mixer", ...at, patternId: null, ch: null } : null);
          }}
          onPointerLeave={() => props.presence?.setPointer(null)}
        >
          <div className="mixer-scale" aria-hidden="true">
            <div className="mixer-scale-marks">
              {DB_MARKS.map((d) => (
                <span key={d} style={{ bottom: `${faderPosOfDb(d) * 100}%` }}>
                  {d > 0 ? `+${d.toFixed(1)}` : d}
                </span>
              ))}
            </div>
          </div>
          {tracks.map((t) => {
            const muted = props.muted.has(t.n);
            const soloed = props.solo === t.n;
            const channels = routedChannels(t.n);
            const tint = channels[0] && t.n > 0 ? `var(--ch-${channels[0].color})` : undefined;
            return (
              <div
                key={t.n}
                role="listitem"
                className="mixer-strip"
                data-strip={t.n}
                data-selected={t.n === selected || undefined}
                data-master={t.n === 0 || undefined}
                data-silenced={muted || (props.solo !== null && t.n !== 0 && !soloed) || undefined}
                style={{ "--strip": tint } as CSSProperties}
                onPointerDown={() => setSelected(t.n)}
              >
                <canvas className="mixer-wave" data-display={display} ref={(el) => void (waves.current[t.n] = el)} aria-hidden="true" />
                <button
                  className="mixer-clip"
                  aria-label={`${t.name} clip light`}
                  onClick={(e) => e.currentTarget.removeAttribute("data-on")}
                  {...hint(`${t.name} · clip light`, "red once the level went over 0 dB · click to clear")}
                />
                {renaming === t.n ? (
                  <input
                    className="mixer-rename"
                    aria-label={`Name of ${t.name}`}
                    autoFocus
                    defaultValue={t.name}
                    onFocus={(e) => e.currentTarget.select()}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") e.currentTarget.blur();
                      if (e.key === "Escape") {
                        e.currentTarget.dataset.cancel = "1";
                        e.currentTarget.blur();
                      }
                      e.stopPropagation();
                    }}
                    onBlur={(e) => {
                      if (!e.currentTarget.dataset.cancel) commands.renameMixerTrack(t.n, e.currentTarget.value);
                      setRenaming(null);
                    }}
                  />
                ) : (
                  <button
                    className="mixer-name"
                    onDoubleClick={() => t.n > 0 && setRenaming(t.n)}
                    {...hint(
                      `${t.name}${channels.length ? ` · ${channels.map((c) => c.name).join(", ")}` : ""}`,
                      t.n > 0 ? "click to show its effects and sends · double-click to rename" : "click to show its effects",
                    )}
                  >
                    <span className="mixer-name-text">{t.name}</span>
                    <span className="mixer-name-num num">{t.n === 0 ? "M" : t.n}</span>
                  </button>
                )}
                <button
                  className="mixer-led"
                  aria-pressed={muted}
                  aria-label={`Mute ${t.name}`}
                  data-solo={soloed || undefined}
                  onClick={() => props.onMute(t.n)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    if (t.n > 0) props.onSolo(t.n);
                  }}
                  {...hint(
                    `${t.name} · ${muted ? "muted" : soloed ? "solo" : "on"}`,
                    t.n > 0 ? "click: mute · right-click: solo · this screen only" : "click: mute · this screen only",
                  )}
                />
                <div className="mixer-knobs">
                  <Knob
                    label={`${t.name} pan`}
                    value={t.pan}
                    min={MIXER_LIMITS.pan.min}
                    max={MIXER_LIMITS.pan.max}
                    defaultValue={MIXER_LIMITS.pan.def}
                    format={formatPan}
                    bipolar
                    size={26}
                    onPreview={(v) => props.onPreview(t.n, v === null ? null : { pan: v })}
                    onCommit={(v) => commands.setMixerTrack(t.n, { pan: v })}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      props.onAutomate({ x: e.clientX, y: e.clientY }, autoTarget.mixer(t.n, "pan"), (t.pan + 100) / 200);
                    }}
                  />
                  <Knob
                    label={`${t.name} stereo separation`}
                    value={t.sep}
                    min={MIXER_LIMITS.sep.min}
                    max={MIXER_LIMITS.sep.max}
                    defaultValue={MIXER_LIMITS.sep.def}
                    format={formatSep}
                    bipolar
                    size={26}
                    onPreview={(v) => props.onPreview(t.n, v === null ? null : { sep: v })}
                    onCommit={(v) => commands.setMixerTrack(t.n, { sep: v })}
                  />
                </div>
                <div className="mixer-fader-row">
                  <Fader
                    label={`${t.name} volume`}
                    value={t.vol}
                    onPreview={(v) => props.onPreview(t.n, v === null ? null : { vol: v })}
                    onCommit={(v) => commands.setMixerTrack(t.n, { vol: v })}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      props.onAutomate({ x: e.clientX, y: e.clientY }, autoTarget.mixer(t.n, "vol"), t.vol / MIXER_LIMITS.vol.max);
                    }}
                  />
                </div>
                <RouteArrow from={sel} to={t} onSend={(on) => commands.setSend(sel.n, t.n, on ? 100 : 0)} />
                {t.effects.some((e) => e) && <span className="mixer-fx-dot" aria-label="Has effects" />}
              </div>
            );
          })}
        </div>
        <TrackDetail track={sel} tracks={tracks} commands={commands} onAutomate={props.onAutomate} bpm={props.bpm} />
      </div>
    </section>
  );
});

/** The selected track: its effect slots (with each effect's knobs) and its sends. */
/**
 * The master's loudness (effects cross-check change 12), as streaming services measure it:
 * momentary, short-term and integrated LUFS, and the highest sample peak. About -14 LUFS
 * integrated is where most streaming services set playback.
 */
function LoudnessReadout() {
  const [l, setL] = useState(engine.loudness());
  useEffect(() => {
    const id = window.setInterval(() => setL(engine.loudness()), 200);
    return () => clearInterval(id);
  }, []);
  const fmt = (v: number | undefined) => (v === undefined || !Number.isFinite(v) ? "–" : v.toFixed(1));
  return (
    <div className="mixer-loudness" role="group" aria-label="Master loudness">
      <h3 className="mixer-detail-title">Loudness</h3>
      <dl>
        <div {...hint("Momentary", "the last 0.4 s, LUFS")}>
          <dt>M</dt>
          <dd className="num">{fmt(l?.momentary)}</dd>
        </div>
        <div {...hint("Short-term", "the last 3 s, LUFS")}>
          <dt>S</dt>
          <dd className="num">{fmt(l?.shortTerm)}</dd>
        </div>
        <div {...hint("Integrated", "since the last reset, LUFS · streaming services play at about -14")}>
          <dt>I</dt>
          <dd className="num">{fmt(l?.integrated)}</dd>
        </div>
        <div {...hint("Peak", "the highest sample since the last reset, dBFS (not true peak)")}>
          <dt>Peak</dt>
          <dd className="num">{fmt(l?.peak)}</dd>
        </div>
      </dl>
      <button className="toolbtn" onClick={() => engine.resetLoudness()} {...hint("Reset loudness", "starts integrated loudness and peak again")}>
        Reset
      </button>
    </div>
  );
}

function TrackDetail({
  track,
  tracks,
  commands,
  onAutomate,
  bpm,
}: {
  track: MixerTrack;
  tracks: readonly MixerTrack[];
  commands: Commands;
  onAutomate: Props["onAutomate"];
  bpm: number;
}) {
  const [open, setOpen] = useState<number | null>(null);
  const sendTargets = tracks.filter((t) => t.n > track.n);
  const sends = Object.entries(track.sends).map(([to, level]) => [Number(to), level] as const);
  return (
    <div className="mixer-detail" aria-label={`${track.name} effects and sends`}>
      {track.n === 0 && <LoudnessReadout />}
      <h3 className="mixer-detail-title">Effects</h3>
      <ol className="mixer-slots">
        {Array.from({ length: FX_SLOTS }, (_, s) => (
          <EffectSlotCard
            key={s}
            track={track}
            slot={s}
            open={open === s}
            onOpen={(o) => setOpen(o ? s : null)}
            commands={commands}
            onAutomate={onAutomate}
            bpm={bpm}
          />
        ))}
      </ol>
      {track.n < INSERTS && (
        <>
          <h3 className="mixer-detail-title">Sends</h3>
          {sends.map(([to, level]) => (
            <div className="mixer-send" key={to}>
              <span>{tracks[to]?.name}</span>
              <Knob
                label={`${track.name} send to ${tracks[to]?.name}`}
                value={level}
                min={0}
                max={100}
                defaultValue={0}
                format={(v) => `${v}%`}
                size={26}
                onCommit={(v) => commands.setSend(track.n, to, v)}
              />
              <span className="num">{level}%</span>
            </div>
          ))}
          <select
            className="mixer-add-send"
            aria-label={`Add a send from ${track.name}`}
            value=""
            onChange={(e) => e.target.value && commands.setSend(track.n, Number(e.target.value), 100)}
          >
            <option value="">Add send to…</option>
            {sendTargets
              .filter((t) => !(t.n in track.sends))
              .map((t) => (
                <option key={t.n} value={t.n}>
                  {t.name}
                </option>
              ))}
          </select>
        </>
      )}
    </div>
  );
}

/**
 * One effect slot. Empty: a drop-down to put an effect in. Filled: a card in the effect's colour
 * with its picture (EffectDisplay), which follows the knobs as they turn, and its knobs when open.
 */
function EffectSlotCard({
  track,
  slot: s,
  open,
  onOpen,
  commands,
  onAutomate,
  bpm,
}: {
  track: MixerTrack;
  slot: number;
  open: boolean;
  onOpen: (open: boolean) => void;
  commands: Commands;
  onAutomate: Props["onAutomate"];
  bpm: number;
}) {
  const fx = track.effects[s] ?? null;
  const spec = fx ? deviceSpec(fx.device) : undefined;
  /** A knob being turned or the picture being dragged: the values before the one shared edit. */
  const [draft, setDraft] = useState<Record<string, number> | null>(null);
  const read = useCallback(
    (id: string) => {
      const p = spec?.params.find((x) => x.id === id);
      if (!p) return 0;
      return draft && id in draft ? readParam(p, draft[id]) : readParam(p, fx?.params[id]);
    },
    [draft, spec, fx],
  );
  const device = fx?.device;
  const meter = useCallback(() => engine.effectMeter(track.n, s), [track.n, s]);
  const spectrum = useCallback(() => engine.effectSpectrum(track.n, s), [track.n, s]);
  return (
    <li className={fx ? "fxcard" : undefined} style={fx ? ({ "--fx": effectColor(fx.device) } as CSSProperties) : undefined}>
      <div className="mixer-slot">
        {fx ? (
          <button
            className="fx-switch"
            aria-pressed={!fx.off}
            aria-label={`${track.name} slot ${s + 1} on`}
            onClick={() => commands.setEffectOn(track.n, s, fx.off === true)}
            {...hint(`${spec?.name} · ${fx.off ? "off" : "on"}`, "click to turn it off or on (its settings stay)")}
          />
        ) : (
          <span className="mixer-slot-num num">{s + 1}</span>
        )}
        <select
          aria-label={`${track.name} slot ${s + 1}`}
          value={fx?.device ?? ""}
          onChange={(e) => {
            commands.setEffect(track.n, s, e.target.value || null);
            if (e.target.value) onOpen(true);
          }}
        >
          <option value="">(empty)</option>
          {EFFECT_SPECS.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </select>
        {fx && spec && (
          <select
            className="fx-preset"
            aria-label={`${track.name} slot ${s + 1} preset`}
            value={matchingPreset(fx.device, read)?.name ?? ""}
            onChange={(e) => {
              const preset = EFFECT_PRESETS[fx.device]?.find((p) => p.name === e.target.value);
              if (preset) commands.setEffectParams(track.n, s, presetValues(fx.device, preset));
            }}
            {...hint(`${spec.name} presets`, "sets every knob of this effect · one undo")}
          >
            <option value="" disabled>
              Preset
            </option>
            {(EFFECT_PRESETS[fx.device] ?? []).map((p) => (
              <option key={p.name} value={p.name}>
                {p.name}
              </option>
            ))}
          </select>
        )}
        {fx && (
          <button className="toolbtn" aria-expanded={open} onClick={() => onOpen(!open)} {...hint(`${spec?.name} settings`)}>
            {open ? "Hide" : "Edit"}
          </button>
        )}
        {fx && (
          <button
            className="toolbtn"
            data-compact
            aria-label={`Remove ${spec?.name ?? "effect"} from ${track.name} slot ${s + 1}`}
            onClick={() => commands.setEffect(track.n, s, null)}
          >
            <CloseGlyph />
          </button>
        )}
      </div>
      {fx && spec && (
        <EffectDisplay
          device={fx.device}
          params={read}
          bpm={bpm}
          meter={device === "comp" ? meter : undefined}
          spectrum={device === "eq" && open ? spectrum : undefined}
          onPreview={setDraft}
          onCommit={(patch) => {
            setDraft(null);
            commands.setEffectParams(track.n, s, patch);
          }}
        />
      )}
      {fx && spec && open && (
        <div className="mixer-params">
          {spec.params.map((p) => (
            <EffectParam
              key={p.id}
              p={p}
              value={readParam(p, fx.params[p.id])}
              label={`${track.name} ${spec.name} ${p.name.toLowerCase()}`}
              onPreview={(v) => setDraft(v === null ? null : { [p.id]: v })}
              onCommit={(v) => {
                setDraft(null);
                commands.setEffectParams(track.n, s, { [p.id]: v });
              }}
              onAutomate={
                EFFECT_AUTOMATABLE[fx.device]?.includes(p.id)
                  ? (at) => onAutomate(at, autoTarget.effect(track.n, s, p.id), paramToUnit(p, readParam(p, fx.params[p.id])))
                  : undefined
              }
            />
          ))}
        </div>
      )}
    </li>
  );
}

/** One effect parameter: a knob (through its curve), or a drop-down for a choice. */
function EffectParam({
  p,
  value,
  label,
  onCommit,
  onPreview,
  onAutomate,
}: {
  p: ParamSpec;
  value: number;
  label: string;
  onCommit: (v: number) => void;
  /** The value while a knob turns (null when it stops). */
  onPreview?: (v: number | null) => void;
  onAutomate?: (at: { x: number; y: number }) => void;
}) {
  if (p.options)
    return (
      <label className="mixer-param">
        <span>{p.name}</span>
        <select aria-label={label} value={value} onChange={(e) => onCommit(Number(e.target.value))}>
          {p.options.map((o, i) => (
            <option key={o} value={i}>
              {o}
            </option>
          ))}
        </select>
      </label>
    );
  return (
    <div className="mixer-param">
      <span>{p.name}</span>
      <Knob
        label={label}
        value={Math.round(paramToUnit(p, value) * UNIT)}
        min={0}
        max={UNIT}
        defaultValue={Math.round(paramToUnit(p, p.def) * UNIT)}
        format={(u) => formatParam(p, paramFromUnit(p, u / UNIT))}
        size={24}
        onPreview={onPreview && ((u) => onPreview(u === null ? null : paramFromUnit(p, u / UNIT)))}
        onCommit={(u) => onCommit(paramFromUnit(p, u / UNIT))}
        onContextMenu={
          onAutomate
            ? (e) => {
                e.preventDefault();
                onAutomate({ x: e.clientX, y: e.clientY });
              }
            : undefined
        }
      />
      <span className="num">{formatParam(p, value)}</span>
    </div>
  );
}
