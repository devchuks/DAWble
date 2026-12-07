/**
 * Channel settings: a window like FL Studio's channel settings, not a list. A header (in the
 * channel's colour) with the name, instrument, mixer track, Reset and close; then two cards side
 * by side: the channel (volume, pan, tuning, Cut itself, colour) and its instrument (for the
 * Sampler, the waveform with Start and End markers you drag; an envelope drawn from its knobs;
 * every other setting as a knob tile). Drag the header to move it; it stays open until closed
 * (X or Escape), as FL's does. Shared with your partner; each change is one edit.
 */
import { createPortal } from "react-dom";
import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import {
  CHANNEL_COLORS,
  CHANNEL_LIMITS,
  CHANNEL_NAME_MAX,
  DEFAULT_CHANNEL,
  INSERTS,
  INSTRUMENTS,
  PITCH_MAX,
  pitchName,
  type ChannelInfo,
  type ChannelSettings,
  type DeviceParams,
  type Instrument,
} from "../../shared/schema";
import { deviceSpec, formatParam, paramFromUnit, paramSpec, paramToUnit, readParam, type ParamSpec } from "../../shared/devices";
import { INSTRUMENT_PRESETS, instrumentPresetValues, matchingInstrumentPreset } from "../../shared/instrumentPresets";
import type { Commands } from "../../shared/commands";
import { Knob } from "../ui/Knob";
import { hint } from "../ui/hint";
import { CloseGlyph, FolderOpenGlyph } from "../ui/icons";
import { importAudioFile, statusText, useSampleStatus } from "../samples/import";
import { samples } from "../samples/browser";
import { silenceBounds, PEAK_FRAMES } from "../samples/peaks";

export const formatVol = (v: number) => `${v}%`;
export const formatPan = (v: number) => (v === 0 ? "Centre" : v < 0 ? `L ${-v}` : `R ${v}`);
export const formatFine = (v: number) => `${v > 0 ? "+" : ""}${v} ct`;

/** A local preview while a knob is dragged: channel settings, or device parameters. */
export type ChannelPatch = Partial<ChannelSettings> & { params?: DeviceParams };

/** Knobs turn in knob-position units (0–1000), mapped through the parameter's curve. */
const UNIT = 1000;
const WINDOW_W = 720;
/** Parameters drawn as the envelope (and their knobs grouped under it). */
const ENVELOPE = ["attack", "decay", "sustain", "release"];
/** The Sampler's Start and End are dragged on its waveform. */
const ON_WAVEFORM = ["start", "end"];

interface Props {
  info: ChannelInfo;
  /** The name of the channel's sample (sampler channels), from the project's sample list. */
  sampleName?: string;
  commands: Commands;
  x: number;
  y: number;
  onPreview: (patch: ChannelPatch | null) => void;
  onCommit: (patch: Partial<ChannelSettings>) => void;
  onClose: () => void;
}

/** A knob with its name above and value below (as openDAW's and FL's device panels). */
function KnobTile(props: {
  name: string;
  label: string;
  value: number;
  min: number;
  max: number;
  def: number;
  format: (v: number) => string;
  bipolar?: boolean;
  onPreview?: (v: number | null) => void;
  onCommit: (v: number) => void;
}) {
  return (
    <div className="knobtile">
      <span className="knobtile-name">{props.name}</span>
      <Knob
        label={props.label}
        value={props.value}
        min={props.min}
        max={props.max}
        defaultValue={props.def}
        format={props.format}
        bipolar={props.bipolar}
        size={34}
        onPreview={props.onPreview}
        onCommit={props.onCommit}
      />
      <span className="knobtile-value num">{props.format(props.value)}</span>
    </div>
  );
}

/** The envelope as a shape: attack up, decay down to sustain, hold, release down. */
function EnvelopeGraph({ a, d, s, r }: { a: number; d: number; s: number; r: number }) {
  const W = 220;
  const H = 64;
  const total = Math.max(1, a + d + r) * 1.25;
  const x = (ms: number) => (ms / total) * W;
  const hold = W * 0.2;
  const ax = x(a);
  const dx = ax + x(d);
  const sy = H - 4 - (s / 100) * (H - 8);
  const rx = Math.min(W, dx + hold + x(r));
  const pts = `0,${H - 4} ${ax},4 ${dx},${sy} ${dx + hold},${sy} ${rx},${H - 4}`;
  return (
    <svg className="envgraph" viewBox={`0 0 ${W} ${H}`} aria-hidden="true" preserveAspectRatio="none">
      <polygon points={`${pts} ${rx},${H} 0,${H}`} className="envgraph-fill" />
      <polyline points={pts} className="envgraph-line" />
    </svg>
  );
}

/** The sample's waveform with Start and End: drag a marker (or the shaded part) to trim. */
function SampleView(props: {
  id: string | null;
  start: number;
  end: number;
  color: string;
  label: string;
  onCommit?: (start: number, end: number) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [drag, setDrag] = useState<{ which: "start" | "end"; value: number } | null>(null);
  const start = drag?.which === "start" ? drag.value : props.start;
  const end = drag?.which === "end" ? drag.value : props.end;
  useSampleStatus(props.id); // re-render when the file arrives
  const peaks = props.id ? samples.peaks(props.id) : undefined;
  const audio = props.id ? samples.get(props.id) : undefined;
  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    const w = c.clientWidth;
    const h = c.clientHeight;
    c.width = Math.round(w * dpr);
    c.height = Math.round(h * dpr);
    const ctx = c.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const css = getComputedStyle(c);
    ctx.fillStyle = css.getPropertyValue("--wave").trim() || css.color;
    if (peaks && audio) {
      const per = Math.max(1, peaks.length / w);
      for (let px = 0; px < w; px++) {
        let p = 0;
        for (let i = Math.floor(px * per); i < Math.min(peaks.length, Math.floor((px + 1) * per) + 1); i++) p = Math.max(p, peaks[i]!);
        const a = Math.max(0.5, p * (h / 2 - 2));
        ctx.fillRect(px, h / 2 - a, 1, a * 2);
      }
    }
  }, [peaks, audio]);
  const pct = (e: { clientX: number }, el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    return Math.round(Math.min(100, Math.max(0, ((e.clientX - r.left) / r.width) * 100)));
  };
  const seconds = audio ? (audio.length / audio.sampleRate) : 0;
  void PEAK_FRAMES;
  return (
    <div
      className="sampleview"
      style={{ "--wave": props.color, "--start": `${start}%`, "--end": `${end}%` } as CSSProperties}
      onPointerDown={(e: ReactPointerEvent<HTMLDivElement>) => {
        if (e.button !== 0 || !peaks || !props.onCommit) return;
        const at = pct(e, e.currentTarget);
        const which = Math.abs(at - start) <= Math.abs(at - end) ? "start" : "end";
        e.currentTarget.setPointerCapture(e.pointerId);
        setDrag({ which, value: at });
      }}
      onPointerMove={(e) => {
        if (!drag) return;
        const at = pct(e, e.currentTarget);
        setDrag({ ...drag, value: drag.which === "start" ? Math.min(at, end - 1) : Math.max(at, start + 1) });
      }}
      onPointerUp={() => {
        if (!drag) return;
        setDrag(null);
        props.onCommit?.(start, end);
      }}
      {...hint(props.label, peaks ? props.onCommit ? `start ${start} % · end ${end} % · ${seconds.toFixed(2)} s · drag near a marker to move it` : `${seconds.toFixed(2)} s` : "no sample, or it hasn't arrived yet")}
    >
      <canvas ref={canvas} aria-hidden="true" />
      <span className="sampleview-shade" data-side="start" />
      <span className="sampleview-shade" data-side="end" />
      {props.onCommit && <>
        <span className="sampleview-marker" data-side="start" />
        <span className="sampleview-marker" data-side="end" />
      </>}
      {!peaks && <span className="sampleview-empty">{props.id ? "Missing sample" : "Drop a sample on the channel, or Load"}</span>}
    </div>
  );
}

export function ChannelSettingsPopup({ info, sampleName, commands, x, y, onPreview, onCommit, onClose }: Props) {
  const sampleStatus = useSampleStatus(info.instrument === "sampler" ? info.sample : null);
  const fileInput = useRef<HTMLInputElement>(null);
  const settings = info;
  const ch = info.ch;
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const [pos, setPos] = useState(() => ({
    x: Math.max(8, Math.min(x, window.innerWidth - WINDOW_W - 8)),
    y: Math.max(8, Math.min(y, window.innerHeight - 460)),
  }));
  const moving = useRef<{ x: number; y: number; from: { x: number; y: number } } | null>(null);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") close.current();
    };
    document.addEventListener("keydown", key);
    ref.current?.querySelector<HTMLElement>("[role=slider]")?.focus();
    return () => document.removeEventListener("keydown", key);
  }, []);

  const name = info.name;
  const color = `var(--ch-${info.color})`;
  const device = deviceSpec(info.instrument);
  const stored = info.params[info.instrument];
  const valueOf = (p: ParamSpec) => readParam(p, stored?.[p.id]);
  const withParam = (p: ParamSpec, v: number): DeviceParams => ({ ...info.params, [info.instrument]: { ...stored, [p.id]: v } });
  const param = (id: string) => device?.params.find((p) => p.id === id);
  const paramTile = (p: ParamSpec) => {
    if (p.options)
      return (
        <label className="knobtile" key={p.id}>
          <span className="knobtile-name">{p.name}</span>
          <select
            aria-label={`${name} ${p.name.toLowerCase()}`}
            value={valueOf(p)}
            onChange={(e) => commands.setChannelParams(ch, info.instrument, { [p.id]: Number(e.target.value) })}
          >
            {p.options.map((o, i) => (
              <option key={o} value={i}>
                {o}
              </option>
            ))}
          </select>
        </label>
      );
    return (
      <KnobTile
        key={p.id}
        name={p.name}
        label={`${name} ${p.name.toLowerCase()}`}
        value={Math.round(paramToUnit(p, valueOf(p)) * UNIT)}
        min={0}
        max={UNIT}
        def={Math.round(paramToUnit(p, p.def) * UNIT)}
        format={(u) => formatParam(p, paramFromUnit(p, u / UNIT))}
        onPreview={(u) => onPreview(u === null ? null : { params: withParam(p, paramFromUnit(p, u / UNIT)) })}
        onCommit={(u) => commands.setChannelParams(ch, info.instrument, { [p.id]: paramFromUnit(p, u / UNIT) })}
      />
    );
  };
  const envelope = device && ENVELOPE.every((id) => param(id));
  const others = device?.params.filter((p) => !(envelope && ENVELOPE.includes(p.id)) && !(info.instrument === "sampler" && ON_WAVEFORM.includes(p.id))) ?? [];
  const paramsDefault = !device || device.params.every((p) => valueOf(p) === p.def);
  const isDefault =
    settings.vol === DEFAULT_CHANNEL.vol &&
    settings.pan === DEFAULT_CHANNEL.pan &&
    settings.root === DEFAULT_CHANNEL.root &&
    settings.fine === DEFAULT_CHANNEL.fine &&
    settings.cut === DEFAULT_CHANNEL.cut;

  // On the page itself, not inside its panel, so it is never under another panel or window.
  return createPortal(
    <div
      ref={ref}
      className="chwin"
      role="dialog"
      aria-label={`${name} channel settings`}
      style={{ left: pos.x, top: pos.y, "--ch": color } as CSSProperties}
    >
      <header
        className="chwin-head"
        onPointerDown={(e) => {
          if ((e.target as HTMLElement).closest("input, select, button")) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          moving.current = { x: e.clientX, y: e.clientY, from: pos };
        }}
        onPointerMove={(e) => {
          const m = moving.current;
          if (!m) return;
          setPos({
            x: Math.max(0, Math.min(window.innerWidth - 120, m.from.x + e.clientX - m.x)),
            y: Math.max(0, Math.min(window.innerHeight - 40, m.from.y + e.clientY - m.y)),
          });
        }}
        onPointerUp={() => (moving.current = null)}
        {...hint(`${name} · channel settings`, "drag the title bar to move · shared with your partner")}
      >
        <span className="chwin-dot" aria-hidden="true" />
        <input
          className="chwin-name"
          aria-label="Channel name"
          maxLength={CHANNEL_NAME_MAX}
          defaultValue={name}
          key={name}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
            e.stopPropagation();
          }}
          onBlur={(e) => commands.renameChannel(ch, e.currentTarget.value)}
        />
        {!info.audioClip && <label className="chwin-pick" {...hint(`${name} instrument`, "the sound this channel plays")}>
            <span>Instrument</span>
            <select aria-label={`${name} instrument`} value={info.instrument} onChange={(e) => commands.setChannelInstrument(ch, e.target.value as Instrument)}>
              {INSTRUMENTS.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name}
                </option>
              ))}
            </select>
        </label>}
        <label className="chwin-pick" {...hint(`${name} mixer track`, "where this channel's sound goes (FL's channel routing)")}>
          <span>Mixer</span>
          <select aria-label={`${name} mixer track`} value={info.out} onChange={(e) => commands.setChannelOut(ch, Number(e.target.value))}>
            {Array.from({ length: INSERTS + 1 }, (_, n) => (
              <option key={n} value={n}>
                {n === 0 ? "Master" : `Insert ${n}`}
              </option>
            ))}
          </select>
        </label>
        <span className="panel-spacer" />
        <button
          className="toolbtn"
          disabled={isDefault && paramsDefault}
          onClick={() => {
            if (!isDefault) onCommit(DEFAULT_CHANNEL);
            if (device && !paramsDefault) commands.setChannelParams(ch, info.instrument, Object.fromEntries(device.params.map((p) => [p.id, p.def])));
          }}
          {...hint("Reset", "volume, pan, tuning, Cut itself and the instrument's settings back to their defaults")}
        >
          Reset
        </button>
        <button className="toolbtn panel-close" aria-label="Close" onClick={onClose}>
          <CloseGlyph />
        </button>
      </header>
      <div className="chwin-body">
        <section className="chwin-card" aria-label="Channel">
          <h4 className="chwin-card-title">Channel</h4>
          <div className="knobtiles">
            <KnobTile
              name="Volume"
              label={`${name} volume`}
              value={settings.vol}
              min={CHANNEL_LIMITS.vol.min}
              max={CHANNEL_LIMITS.vol.max}
              def={CHANNEL_LIMITS.vol.def}
              format={formatVol}
              onPreview={(v) => onPreview(v === null ? null : { vol: v })}
              onCommit={(v) => onCommit({ vol: v })}
            />
            <KnobTile
              name="Pan"
              label={`${name} pan`}
              value={settings.pan}
              min={CHANNEL_LIMITS.pan.min}
              max={CHANNEL_LIMITS.pan.max}
              def={CHANNEL_LIMITS.pan.def}
              format={formatPan}
              bipolar
              onPreview={(v) => onPreview(v === null ? null : { pan: v })}
              onCommit={(v) => onCommit({ pan: v })}
            />
            {!info.audioClip && <>
                <KnobTile
                  name="Fine tune"
                  label={`${name} fine tune`}
                  value={settings.fine}
                  min={CHANNEL_LIMITS.fine.min}
                  max={CHANNEL_LIMITS.fine.max}
                  def={CHANNEL_LIMITS.fine.def}
                  format={formatFine}
                  bipolar
                  onPreview={(v) => onPreview(v === null ? null : { fine: v })}
                  onCommit={(v) => onCommit({ fine: v })}
                />
                <label className="knobtile" {...hint(`${name} root note`, "the key that plays the sound at its natural pitch")}>
                  <span className="knobtile-name">Root note</span>
                  <select aria-label={`${name} root note`} value={settings.root} onChange={(e) => onCommit({ root: Number(e.target.value) })}>
                    {Array.from({ length: PITCH_MAX + 1 }, (_, p) => PITCH_MAX - p).map((p) => (
                      <option key={p} value={p}>
                        {pitchName(p)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="knobtile chwin-toggle" {...hint(`${name} cut itself`, "a new note stops the one still sounding, so 808s and long notes don't pile up")}>
                  <span className="knobtile-name">Cut itself</span>
                  <input type="checkbox" aria-label={`${name} cut itself`} checked={settings.cut === 1} onChange={(e) => onCommit({ cut: e.target.checked ? 1 : 0 })} />
                </label>
            </>}
          </div>
          <div className="chwin-colors" role="radiogroup" aria-label={`${name} colour`}>
            {Array.from({ length: CHANNEL_COLORS }, (_, c) => (
              <button
                key={c}
                role="radio"
                aria-checked={info.color === c}
                aria-label={`Colour ${c + 1}`}
                className="chset-color"
                style={{ background: `var(--ch-${c})` }}
                onClick={() => commands.setChannelColor(ch, c)}
              />
            ))}
          </div>
        </section>
        {device && device.params.length > 0 && (
          <section className="chwin-card chwin-device" aria-label={info.audioClip ? "Audio Clip" : device.name}>
            <h4 className="chwin-card-title">{info.audioClip ? "Audio Clip" : device.name}</h4>
            {!info.audioClip && INSTRUMENT_PRESETS[info.instrument] && (
              <select
                className="fx-preset chwin-preset"
                aria-label={`${name} preset`}
                value={
                  matchingInstrumentPreset(info.instrument, (id) => {
                    const spec = paramSpec(info.instrument, id);
                    return spec ? readParam(spec, info.params[info.instrument]?.[id]) : 0;
                  })?.name ?? ""
                }
                onChange={(e) => {
                  const preset = INSTRUMENT_PRESETS[info.instrument]?.find((x) => x.name === e.target.value);
                  if (preset) commands.setChannelParams(ch, info.instrument, instrumentPresetValues(info.instrument, preset));
                }}
                {...hint(`${device.name} presets`, "sets every knob of the instrument · one undo")}
              >
                <option value="" disabled>
                  Preset
                </option>
                {INSTRUMENT_PRESETS[info.instrument]!.map((x) => (
                  <option key={x.name} value={x.name}>
                    {x.name}
                  </option>
                ))}
              </select>
            )}
            {info.instrument === "sampler" && (
              <>
                <div className="chwin-sample">
                  <span className="chwin-sample-name" {...hint(sampleName ?? "No sample", statusText(sampleStatus) ?? undefined)}>
                    {sampleName ?? "No sample"}
                    {statusText(sampleStatus) && <em className="chset-sample-status">{statusText(sampleStatus)}</em>}
                  </span>
                  <input
                    ref={fileInput}
                    type="file"
                    accept="audio/*,.wav,.mp3,.ogg,.flac,.aif,.aiff"
                    hidden
                    onChange={async (e) => {
                      const file = e.currentTarget.files?.[0];
                      e.currentTarget.value = "";
                      const s = file && (await importAudioFile(file));
                      if (s) commands.setChannelSample(ch, s);
                    }}
                  />
                  <button className="toolbtn" onClick={() => fileInput.current?.click()} {...hint("Load sample", "pick an audio file · or drop one on the channel")}>
                    {info.audioClip && <FolderOpenGlyph />}
                    Load
                  </button>
                  {!info.audioClip && <button
                      className="toolbtn"
                      disabled={!info.sample || !samples.peaks(info.sample)}
                      onClick={() => {
                        const id = info.sample!;
                        const audio = samples.get(id);
                        const peaks = samples.peaks(id);
                        if (!audio || !peaks) return;
                        const bounds = silenceBounds(peaks, audio.length);
                        if (!bounds) return;
                        commands.setChannelParams(ch, "sampler", {
                          // Outwards to the hundredth, so the trim never cuts into the sound (finding 56).
                          start: Math.min(99, Math.floor((bounds.start / audio.length) * 10000) / 100),
                          end: Math.max(1, Math.ceil((bounds.end / audio.length) * 10000) / 100),
                        });
                      }}
                      {...hint("Trim", "cuts the silence at the start and end (FL's Trim)")}
                    >
                      Trim
                  </button>}
                </div>
                <SampleView
                  id={info.sample}
                  start={info.audioClip ? 0 : valueOf(param("start")!)}
                  end={info.audioClip ? 100 : valueOf(param("end")!)}
                  color={color}
                  label={`${name} sample`}
                  onCommit={info.audioClip ? undefined : (start, end) => commands.setChannelParams(ch, "sampler", { start, end })}
                />
              </>
            )}
            {!info.audioClip && envelope && (
              <div className="chwin-env">
                <EnvelopeGraph a={valueOf(param("attack")!)} d={valueOf(param("decay")!)} s={valueOf(param("sustain")!)} r={valueOf(param("release")!)} />
                <div className="knobtiles">{ENVELOPE.map((id) => paramTile(param(id)!))}</div>
              </div>
            )}
            {!info.audioClip && <div className="knobtiles">{others.map(paramTile)}</div>}
          </section>
        )}
      </div>
    </div>,
    document.body,
  );
}
