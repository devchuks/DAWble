/**
 * The Piano Roll's windows: note properties (double-click a note), Quantize (Alt+Q), and the
 * settings of the Arpeggiate, Strum and Randomize tools. Each applies as one edit.
 */
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { FINE_MAX, NOTE_PAN_MAX, PITCH_MAX, STEP_TICKS, VEL_MAX, VEL_MIN, type Note } from "../../../shared/schema";
import { CloseGlyph, RestoreGlyph } from "../../ui/icons";
import { pitchName } from "./geometry";
import type { ArpDirection, ArpOptions, QuantizeOptions, RandomOptions } from "./noteTools";

/** Grids the tools offer (ticks), FL's names. */
export const TOOL_GRIDS: readonly { label: string; ticks: number }[] = [
  { label: "Bar", ticks: STEP_TICKS * 16 },
  { label: "Beat", ticks: STEP_TICKS * 4 },
  { label: "1/2 beat", ticks: STEP_TICKS * 2 },
  { label: "Step", ticks: STEP_TICKS },
  { label: "1/2 step", ticks: STEP_TICKS / 2 },
  { label: "1/3 step", ticks: STEP_TICKS / 3 },
  { label: "1/4 step", ticks: STEP_TICKS / 4 },
];

function Window({ title, onCancel, onApply, children }: { title: string; onCancel: () => void; onApply: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    ref.current?.showModal();
  }, []);
  return createPortal(
    <dialog
      ref={ref}
      className="studio-modal"
      aria-label={title}
      onCancel={onCancel}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter" && !(e.target as HTMLElement).closest("button")) {
          e.preventDefault();
          onApply();
        }
      }}
    >
      <div className="dialog notetool-dialog">
        <h1>{title}</h1>
        {children}
        <div className="dialog-actions">
          <button className="toolbtn" onClick={onCancel}>
            <CloseGlyph /> Cancel
          </button>
          <button className="toolbtn" onClick={onApply}>
            <RestoreGlyph /> Apply
          </button>
        </div>
      </div>
    </dialog>,
    document.body,
  );
}

function NumberField({ label, value, min, max, step = 1, unit, onChange, autoFocus }: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  onChange: (v: number) => void;
  autoFocus?: boolean;
}) {
  return (
    <label className="export-field">
      <span>{label}</span>
      <span className="notetool-number">
        <input
          type="number"
          aria-label={label}
          value={value}
          min={min}
          max={max}
          step={step}
          autoFocus={autoFocus}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => {
            const v = Number(e.target.value);
            if (Number.isFinite(v)) onChange(Math.min(max, Math.max(min, v)));
          }}
        />
        {unit && <span>{unit}</span>}
      </span>
    </label>
  );
}

function GridField({ label, value, onChange }: { label: string; value: number; onChange: (ticks: number) => void }) {
  return (
    <label className="export-field">
      <span>{label}</span>
      <select aria-label={label} value={value} onChange={(e) => onChange(Number(e.target.value))}>
        {TOOL_GRIDS.map((g) => (
          <option key={g.label} value={g.ticks}>
            {g.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function Check({ label, checked, onChange }: { label: string; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="export-check">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

export type NoteEdit = { pitch?: number; vel?: number; pan?: number; fine?: number; len?: number; slide?: boolean; porta?: boolean; mute?: boolean };

/** FL's note properties: the note's pitch, length, velocity, pan, fine pitch, and its slide, portamento and mute marks. */
export function NotePropsDialog({ note, count, onCancel, onApply }: { note: Note; count: number; onCancel: () => void; onApply: (edit: NoteEdit) => void }) {
  const [v, setV] = useState({
    pitch: note.pitch,
    vel: note.vel,
    pan: note.pan ?? 0,
    fine: note.fine ?? 0,
    steps: note.len / STEP_TICKS,
    slide: note.slide === true,
    porta: note.porta === true,
    mute: note.mute === true,
  });
  // With several notes selected, only what was changed is applied to all of them.
  const changed = (): NoteEdit => {
    const out: NoteEdit = {};
    if (v.pitch !== note.pitch) out.pitch = v.pitch;
    if (v.vel !== note.vel) out.vel = v.vel;
    if (v.pan !== (note.pan ?? 0)) out.pan = v.pan;
    if (v.fine !== (note.fine ?? 0)) out.fine = v.fine;
    const len = Math.max(1, Math.round(v.steps * STEP_TICKS));
    if (len !== note.len) out.len = len;
    if (v.slide !== (note.slide === true)) out.slide = v.slide;
    if (v.porta !== (note.porta === true)) out.porta = v.porta;
    if (v.mute !== (note.mute === true)) out.mute = v.mute;
    return out;
  };
  return (
    <Window title={count > 1 ? `Note properties (${count} notes)` : "Note properties"} onCancel={onCancel} onApply={() => onApply(changed())}>
      <NumberField label={`Key (${pitchName(v.pitch)})`} value={v.pitch} min={0} max={PITCH_MAX} onChange={(pitch) => setV({ ...v, pitch })} />
      <NumberField label="Length" value={Number(v.steps.toFixed(3))} min={0.01} max={1024} step={0.25} unit="steps" onChange={(steps) => setV({ ...v, steps })} />
      <NumberField label="Velocity" value={v.vel} min={VEL_MIN} max={VEL_MAX} onChange={(vel) => setV({ ...v, vel })} autoFocus />
      <NumberField label="Pan" value={v.pan} min={-NOTE_PAN_MAX} max={NOTE_PAN_MAX} onChange={(pan) => setV({ ...v, pan: Math.round(pan) })} />
      <NumberField label="Fine pitch" value={v.fine} min={-FINE_MAX} max={FINE_MAX} unit="cents" onChange={(fine) => setV({ ...v, fine: Math.round(fine) })} />
      <Check label="Slide (bends the sounding note to this pitch)" checked={v.slide} onChange={(slide) => setV({ ...v, slide })} />
      <Check label="Portamento (glides from the previous note)" checked={v.porta} onChange={(porta) => setV({ ...v, porta })} />
      <Check label="Muted" checked={v.mute} onChange={(mute) => setV({ ...v, mute })} />
    </Window>
  );
}

export function QuantizeDialog({ grid, onCancel, onApply }: { grid: number; onCancel: () => void; onApply: (o: QuantizeOptions) => void }) {
  const [o, setO] = useState<QuantizeOptions>({ grid, start: 1, end: 0 });
  return (
    <Window title="Quantize" onCancel={onCancel} onApply={() => onApply(o)}>
      <GridField label="Grid" value={o.grid} onChange={(g) => setO({ ...o, grid: g })} />
      <NumberField label="Start" value={Math.round(o.start * 100)} min={0} max={100} unit="%" onChange={(p) => setO({ ...o, start: p / 100 })} autoFocus />
      <NumberField label="End" value={Math.round(o.end * 100)} min={0} max={100} unit="%" onChange={(p) => setO({ ...o, end: p / 100 })} />
    </Window>
  );
}

export function ArpDialog({ onCancel, onApply }: { onCancel: () => void; onApply: (o: ArpOptions) => void }) {
  const [o, setO] = useState<ArpOptions>({ step: STEP_TICKS, gate: 0.8, direction: "up", octaves: 1 });
  return (
    <Window title="Arpeggiate" onCancel={onCancel} onApply={() => onApply(o)}>
      <GridField label="Time" value={o.step} onChange={(step) => setO({ ...o, step })} />
      <NumberField label="Gate" value={Math.round(o.gate * 100)} min={10} max={100} unit="%" onChange={(p) => setO({ ...o, gate: p / 100 })} autoFocus />
      <label className="export-field">
        <span>Direction</span>
        <select aria-label="Direction" value={o.direction} onChange={(e) => setO({ ...o, direction: e.target.value as ArpDirection })}>
          <option value="up">Up</option>
          <option value="down">Down</option>
          <option value="updown">Up and down</option>
          <option value="random">Random</option>
        </select>
      </label>
      <NumberField label="Range" value={o.octaves} min={1} max={3} unit="octaves" onChange={(octaves) => setO({ ...o, octaves: Math.round(octaves) })} />
    </Window>
  );
}

export function StrumDialog({ onCancel, onApply }: { onCancel: () => void; onApply: (time: number, up: boolean) => void }) {
  const [time, setTime] = useState(30);
  const [up, setUp] = useState(true);
  return (
    <Window title="Strum" onCancel={onCancel} onApply={() => onApply(time, up)}>
      <NumberField label="Time" value={time} min={1} max={STEP_TICKS * 4} unit="ticks per note" onChange={(t) => setTime(Math.round(t))} autoFocus />
      <label className="export-field">
        <span>Direction</span>
        <select aria-label="Direction" value={up ? "up" : "down"} onChange={(e) => setUp(e.target.value === "up")}>
          <option value="up">Up (lowest first)</option>
          <option value="down">Down (highest first)</option>
        </select>
      </label>
    </Window>
  );
}

export function RandomDialog({ low, onCancel, onApply }: { low: number; onCancel: () => void; onApply: (o: RandomOptions) => void }) {
  const [o, setO] = useState<RandomOptions>({ grid: STEP_TICKS, density: 0.5, low, octaves: 1, maxCells: 2 });
  return (
    <Window title="Randomize" onCancel={onCancel} onApply={() => onApply(o)}>
      <GridField label="Grid" value={o.grid} onChange={(grid) => setO({ ...o, grid })} />
      <NumberField label="Density" value={Math.round(o.density * 100)} min={5} max={100} unit="%" onChange={(p) => setO({ ...o, density: p / 100 })} autoFocus />
      <NumberField label={`Lowest key (${pitchName(o.low)})`} value={o.low} min={0} max={PITCH_MAX} onChange={(l) => setO({ ...o, low: Math.round(l) })} />
      <NumberField label="Range" value={o.octaves} min={1} max={4} unit="octaves" onChange={(octaves) => setO({ ...o, octaves: Math.round(octaves) })} />
      <NumberField label="Longest note" value={o.maxCells} min={1} max={16} unit="grid cells" onChange={(c) => setO({ ...o, maxCells: Math.round(c) })} />
    </Window>
  );
}
