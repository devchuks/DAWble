import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { hint } from "./hint";

interface KnobProps {
  /** Spoken and shown in the hint bar, e.g. "Kick volume". */
  label: string;
  value: number;
  min: number;
  max: number;
  defaultValue: number;
  format: (v: number) => string;
  /** Draws the arc from the middle (pan, fine tune) instead of from the left. */
  bipolar?: boolean;
  /** Value change per pixel dragged; Shift divides it by 4. */
  perPixel?: number;
  /** Called continuously while dragging or turning, for a local preview; null when it ends. */
  onPreview?: (v: number | null) => void;
  /** Called once when a gesture ends: this is the shared edit. */
  onCommit: (v: number) => void;
  size?: number;
  /** Right-click (FL: "Create automation clip"). */
  onContextMenu?: (e: { clientX: number; clientY: number; preventDefault(): void }) => void;
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const WHEEL_COMMIT_MS = 400;

/**
 * A small rotary knob, as on FL Studio's channel rack. Drag up or down (Shift for fine), scroll,
 * or use the arrow keys; double-click or Alt+click resets. A drag or a burst of scrolling is
 * one shared edit, committed when it ends.
 */
export function Knob(props: KnobProps) {
  const { label, value, min, max, defaultValue, format, bipolar, onPreview, onCommit } = props;
  const size = props.size ?? 20;
  const perPixel = props.perPixel ?? (max - min) / 150;
  const [draft, setDraft] = useState<number | null>(null);
  /** `from` is the value when the gesture began: the preview flows back in as `value` meanwhile. */
  const drag = useRef<{ pointerId: number; y: number; start: number; value: number; from: number } | null>(null);
  const wheel = useRef<{ value: number; from: number; timer: ReturnType<typeof setTimeout> } | null>(null);
  const shown = draft ?? value;
  const el = useRef<HTMLDivElement>(null);
  // Removed mid-drag (its window closed, or a partner deleted the channel): the preview is cleared,
  // so you don't hear a value that isn't stored (finding 56).
  const previewing = useRef(onPreview);
  previewing.current = onPreview;
  useEffect(
    () => () => {
      if (drag.current || wheel.current) previewing.current?.(null);
      if (wheel.current) clearTimeout(wheel.current.timer);
    },
    [],
  );

  const preview = (v: number) => {
    const next = clamp(Math.round(v), min, max);
    setDraft(next);
    onPreview?.(next);
    return next;
  };
  const finish = (v: number | null, from = value) => {
    setDraft(null);
    onPreview?.(null);
    if (v !== null && v !== from) onCommit(v);
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || drag.current) return;
    e.preventDefault();
    e.currentTarget.focus();
    if (e.altKey) {
      finish(defaultValue);
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { pointerId: e.pointerId, y: e.clientY, start: value, value, from: value };
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (d?.pointerId !== e.pointerId) return;
    if (e.pointerType === "mouse" && e.buttons === 0) {
      finishDrag(e.pointerId, false);
      return;
    }
    // Measured from the last position, so pressing or releasing Shift mid-drag doesn't jump.
    d.start += (d.y - e.clientY) * perPixel * (e.shiftKey ? 0.25 : 1);
    d.y = e.clientY;
    d.value = preview(d.start);
  };
  const finishDrag = (pointerId: number, commit: boolean) => {
    const d = drag.current;
    if (d?.pointerId !== pointerId) return;
    drag.current = null;
    finish(commit ? d.value : null, d.from);
  };

  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const w = wheel.current ?? { value, from: value, timer: setTimeout(() => undefined, 0) };
    clearTimeout(w.timer);
    const notch = Math.max(1, Math.round((max - min) / 50));
    w.value = preview(w.value + (e.deltaY < 0 ? notch : -notch));
    w.timer = setTimeout(() => {
      const done = wheel.current;
      wheel.current = null;
      if (done) finish(done.value, done.from);
    }, WHEEL_COMMIT_MS);
    wheel.current = w;
  };

  // React's wheel listener is passive and can't stop the panel scrolling while the knob turns.
  const onWheelRef = useRef(onWheel);
  onWheelRef.current = onWheel;
  useEffect(() => {
    const node = el.current;
    if (!node) return;
    const listener = (e: WheelEvent) => onWheelRef.current(e);
    node.addEventListener("wheel", listener, { passive: false });
    return () => node.removeEventListener("wheel", listener);
  }, []);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const by = e.shiftKey ? 10 : 1;
    const next =
      e.key === "ArrowUp" || e.key === "ArrowRight"
        ? value + by
        : e.key === "ArrowDown" || e.key === "ArrowLeft"
          ? value - by
          : e.key === "Home"
            ? min
            : e.key === "End"
              ? max
              : e.key === "Delete" || e.key === "Backspace"
                ? defaultValue
                : null;
    if (next === null) return;
    e.preventDefault();
    e.stopPropagation();
    finish(clamp(next, min, max));
  };

  // Arc from 225° (min) clockwise to -45° (max), 270° in all.
  const r = size / 2 - 2;
  const c = size / 2;
  const angle = (v: number) => (225 - ((v - min) / (max - min)) * 270) * (Math.PI / 180);
  const point = (a: number) => [c + r * Math.cos(a), c - r * Math.sin(a)] as const;
  const arc = (from: number, to: number) => {
    const [x0, y0] = point(angle(from));
    const [x1, y1] = point(angle(to));
    const large = Math.abs(((to - from) / (max - min)) * 270) > 180 ? 1 : 0;
    const sweep = to > from ? 1 : 0;
    return `M${x0} ${y0}A${r} ${r} 0 ${large} ${sweep} ${x1} ${y1}`;
  };
  const origin = bipolar ? (min + max) / 2 : min;
  const [px, py] = point(angle(shown));

  return (
    <div
      onContextMenu={props.onContextMenu}
      ref={el}
      className="knob"
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={shown}
      aria-valuetext={format(shown)}
      data-changed={shown !== defaultValue || undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(e) => finishDrag(e.pointerId, true)}
      onPointerCancel={(e) => finishDrag(e.pointerId, false)}
      onLostPointerCapture={(e) => finishDrag(e.pointerId, false)}
      onDoubleClick={() => finish(defaultValue)}
      onKeyDown={onKeyDown}
      {...hint(`${label} · ${format(shown)}`, "drag up or down · Shift: fine · double-click to reset")}
    >
      <svg
        style={{ width: `calc(${size}px * var(--ui-scale))`, height: `calc(${size}px * var(--ui-scale))` }}
        viewBox={`0 0 ${size} ${size}`}
        aria-hidden="true"
      >
        <path className="knob-track" d={arc(min, max)} />
        {shown !== origin && <path className="knob-value" d={arc(Math.min(origin, shown), Math.max(origin, shown))} />}
        <line className="knob-pointer" x1={c} y1={c} x2={px} y2={py} />
      </svg>
    </div>
  );
}
