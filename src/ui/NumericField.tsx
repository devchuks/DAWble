import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type WheelEvent } from "react";
import { hint } from "./hint";

interface NumericFieldProps {
  label: string;
  value: number;
  min: number;
  max: number;
  /** Change per pixel dragged and per wheel notch. */
  step: number;
  /** Change per pixel with Shift held. */
  fineStep: number;
  defaultValue: number;
  format: (v: number) => string;
  unit?: string;
  /**
   * With presets, a plain click opens a panel with a box to type into and these values to pick
   * from. Without them, double-click types in place.
   */
  presets?: readonly number[];
  /** Called continuously while dragging, for a local preview. */
  onPreview?: (v: number) => void;
  /** Called once when a gesture ends: this is the shared edit. */
  onCommit: (v: number) => void;
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/**
 * A number on a recessed display. Click to type or pick a preset; drag up/down (Shift for fine);
 * scroll; Alt+click to reset. Only the final value is committed, so a drag is one shared edit.
 */
export function NumericField(props: NumericFieldProps) {
  const { label, value, min, max, step, fineStep, defaultValue, format, unit, presets, onPreview, onCommit } =
    props;
  const [draft, setDraft] = useState<number | null>(null);
  const [typing, setTyping] = useState<string | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const drag = useRef<{ y: number; start: number; moved: boolean } | null>(null);
  const wheelTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shown = draft ?? value;

  const preview = (v: number) => {
    const next = clamp(Math.round(v * 100) / 100, min, max);
    setDraft(next);
    onPreview?.(next);
    return next;
  };

  const commit = (v: number) => {
    setDraft(null);
    const next = clamp(Math.round(v * 100) / 100, min, max);
    if (next !== value) onCommit(next);
  };

  const onPointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    if (e.altKey) {
      commit(defaultValue);
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { y: e.clientY, start: value, moved: false };
  };

  const onPointerMove = (e: PointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (!d) return;
    const dy = d.y - e.clientY;
    if (Math.abs(dy) > 2) d.moved = true;
    if (d.moved) preview(d.start + dy * (e.shiftKey ? fineStep : step));
  };

  const onPointerUp = () => {
    const d = drag.current;
    drag.current = null;
    if (d?.moved && draft !== null) commit(draft);
    else if (d && presets) setPanelOpen((o) => !o);
  };

  const onWheel = (e: WheelEvent<HTMLButtonElement>) => {
    const next = preview(shown + (e.deltaY < 0 ? 1 : -1) * (e.shiftKey ? fineStep : step));
    if (wheelTimer.current) clearTimeout(wheelTimer.current);
    wheelTimer.current = setTimeout(() => commit(next), 400);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    const dir = { ArrowUp: 1, ArrowDown: -1 }[e.key];
    if (dir !== undefined) {
      e.preventDefault();
      commit(value + dir * (e.shiftKey ? fineStep : step));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (presets) setPanelOpen(true);
      else setTyping(format(value));
    }
  };

  if (typing !== null) {
    const finishTyping = (save: boolean) => {
      const parsed = Number.parseFloat(typing);
      setTyping(null);
      if (save && Number.isFinite(parsed)) commit(parsed);
    };
    return (
      <span className="numfield" data-typing>
        <input
          className="numfield-input num"
          aria-label={label}
          autoFocus
          value={typing}
          onChange={(e) => setTyping(e.target.value)}
          onBlur={() => finishTyping(true)}
          onKeyDown={(e) => {
            if (e.key === "Enter") finishTyping(true);
            if (e.key === "Escape") finishTyping(false);
          }}
        />
        {unit && <span className="numfield-unit">{unit}</span>}
      </span>
    );
  }

  return (
    <span className="numfield-wrap">
      <button
        className="numfield"
        aria-label={`${label}: ${format(shown)}${unit ? ` ${unit}` : ""}`}
        aria-haspopup={presets ? "dialog" : undefined}
        aria-expanded={presets ? panelOpen : undefined}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => (drag.current = null)}
        onDoubleClick={() => !presets && setTyping(format(value))}
        onWheel={onWheel}
        onKeyDown={onKeyDown}
        {...hint(
          `${label} · ${format(shown)}${unit ? ` ${unit}` : ""}`,
          presets
            ? "click to type or pick · drag up or down · Shift for fine · Alt+click to reset"
            : "drag up or down · Shift for fine · double-click to type · Alt+click to reset",
        )}
      >
        <span className="numfield-value num">{format(shown)}</span>
        {unit && <span className="numfield-unit">{unit}</span>}
      </button>
      {panelOpen && presets && (
        <PresetPanel
          label={label}
          value={value}
          min={min}
          max={max}
          presets={presets}
          format={format}
          onPick={(v) => {
            commit(v);
            setPanelOpen(false);
          }}
          onClose={() => setPanelOpen(false)}
        />
      )}
    </span>
  );
}

function PresetPanel(props: {
  label: string;
  value: number;
  min: number;
  max: number;
  presets: readonly number[];
  format: (v: number) => string;
  onPick: (v: number) => void;
  onClose: () => void;
}) {
  const { label, value, min, max, presets, format, onPick } = props;
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(props.onClose);
  close.current = props.onClose;
  const [text, setText] = useState(format(value));
  const parsed = Number.parseFloat(text);
  const valid = Number.isFinite(parsed) && parsed >= min && parsed <= max;

  useEffect(() => {
    const outside = (e: globalThis.PointerEvent) => {
      if (!ref.current?.contains(e.target as Node) && !(e.target as Element).closest?.(".numfield")) close.current();
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, []);

  return (
    <div
      ref={ref}
      className="presetpanel"
      role="dialog"
      aria-label={`${label} presets`}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          props.onClose();
        }
      }}
    >
      <label className="presetpanel-type">
        <span>Type</span>
        <input
          className="num"
          aria-label={`${label}, type a value from ${min} to ${max}`}
          autoFocus
          inputMode="decimal"
          value={text}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && valid) onPick(parsed);
          }}
          data-invalid={!valid || undefined}
        />
        <button className="toolbtn" disabled={!valid} onClick={() => onPick(parsed)}>
          Set
        </button>
      </label>
      {!valid && (
        <p className="presetpanel-error">
          Enter a number from {min} to {max}.
        </p>
      )}
      <div className="presetpanel-grid">
        {presets.map((p) => (
          <button
            key={p}
            className="presetpanel-item num"
            aria-pressed={p === value}
            onClick={() => onPick(p)}
          >
            {p}
          </button>
        ))}
      </div>
    </div>
  );
}
