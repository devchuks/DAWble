import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { hint } from "./hint";

export interface StepChange {
  step: number;
  on: boolean;
}

interface StepRowProps {
  /** Channel name, for labels and hints. */
  name: string;
  /** CSS custom property with the channel colour, e.g. "var(--ch-0)". */
  color: string;
  steps: readonly boolean[];
  /** Step under the playhead while playing, or null. */
  current?: number | null;
  /**
   * Called once per gesture with every step it changed: a click is one change, a drag across
   * steps is several, and both are one edit (one undo step).
   */
  onCommit: (changes: StepChange[]) => void;
  disabled?: boolean;
  /** Steps partners are pointing at: step → CSS colour, drawn as an outline. */
  marks?: ReadonlyMap<number, string>;
  /** The step under your pointer (null when it leaves), for partners' outlines. */
  onHoverStep?: (step: number | null) => void;
  /** Velocity (1–127) of each lit step's note, drawn as its fill height. */
  velocities?: readonly (number | null)[];
  /** The wheel over a lit step changes its velocity: one edit when the wheel stops. */
  onVelocity?: (step: number, vel: number) => void;
}

/** A burst of wheel turns is one edit, committed this long after the last turn. */
const WHEEL_COMMIT_MS = 400;

/**
 * One channel's steps. Click toggles; dragging paints the first cell's new state across the
 * row; right-click (or right-drag) clears. Steps are grouped in fours.
 * Arrow keys move between steps; Space or Enter toggles.
 */
export function StepRow({ name, color, steps, current = null, onCommit, disabled, marks, onHoverStep, velocities, onVelocity }: StepRowProps) {
  const [preview, setPreview] = useState<Map<number, boolean> | null>(null);
  const [velPreview, setVelPreview] = useState<{ step: number; vel: number } | null>(null);
  const wheel = useRef<{ step: number; vel: number; timer: ReturnType<typeof setTimeout> } | null>(null);
  const velOf = (i: number) => (velPreview?.step === i ? velPreview.vel : (velocities?.[i] ?? null));
  // Wheel over a lit step: velocity. React's wheel handlers are passive (they can't stop the
  // panel scrolling), so this one is added directly.
  const row = useRef<HTMLDivElement>(null);
  const onWheel = useRef<(e: WheelEvent) => void>(() => undefined);
  onWheel.current = (e: WheelEvent) => {
        const i = stepAt(e.target);
        const vel = i === null ? null : velOf(i);
        if (i === null || vel === null || !onVelocity || disabled || e.ctrlKey) return;
        e.preventDefault();
        const start = wheel.current?.step === i ? wheel.current.vel : vel;
        const next = Math.min(127, Math.max(1, start + (e.deltaY < 0 ? 1 : -1) * (e.shiftKey ? 1 : 5)));
        if (wheel.current) clearTimeout(wheel.current.timer);
        const timer = setTimeout(() => {
          wheel.current = null;
          setVelPreview(null);
          if (next !== vel) onVelocity(i, next);
        }, WHEEL_COMMIT_MS);
        wheel.current = { step: i, vel: next, timer };
        setVelPreview({ step: i, vel: next });
  };
  useEffect(() => {
    const el = row.current;
    if (!el) return;
    const listener = (e: WheelEvent) => onWheel.current(e);
    el.addEventListener("wheel", listener, { passive: false });
    return () => el.removeEventListener("wheel", listener);
  }, []);
  const [focusIndex, setFocusIndex] = useState(0);
  const paint = useRef<{ value: boolean; changes: Map<number, boolean>; last: number } | null>(null);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);

  const shown = (i: number) => preview?.get(i) ?? steps[i] ?? false;

  /**
   * Paints every step between the last one touched and `i`: browsers don't send a pointer
   * event for each cell during a fast drag, so without filling the gap cells get skipped.
   */
  const touch = (i: number) => {
    const p = paint.current;
    if (!p) return;
    const [from, to] = p.last < 0 ? [i, i] : [Math.min(p.last, i), Math.max(p.last, i)];
    p.last = i;
    let changed = false;
    for (let s = from; s <= to; s++) {
      if (p.changes.has(s) || (steps[s] ?? false) === p.value) continue;
      p.changes.set(s, p.value);
      changed = true;
    }
    if (changed) setPreview(new Map(p.changes));
  };

  const finish = () => {
    const p = paint.current;
    paint.current = null;
    setPreview(null);
    if (p?.changes.size) onCommit([...p.changes].map(([step, on]) => ({ step, on })));
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    const i = stepAt(e.target);
    if (i === null || disabled || (e.button !== 0 && e.button !== 2)) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    paint.current = {
      value: e.button === 0 ? !(steps[i] ?? false) : false,
      changes: new Map(),
      last: -1,
    };
    setFocusIndex(i);
    touch(i);
  };

  const hovered = useRef<number | null>(null);
  const hoverStep = (i: number | null) => {
    if (hovered.current === i) return;
    hovered.current = i;
    onHoverStep?.(i);
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    hoverStep(stepAt(e.target));
    if (!paint.current) return;
    const i = stepAt(document.elementFromPoint(e.clientX, e.clientY));
    if (i !== null) touch(i);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const move = { ArrowRight: 1, ArrowLeft: -1, Home: -Infinity, End: Infinity }[e.key];
    if (move !== undefined) {
      e.preventDefault();
      const next = Math.min(steps.length - 1, Math.max(0, focusIndex + move));
      setFocusIndex(next);
      buttons.current[next]?.focus();
    } else if (e.key === "Enter" && !disabled) {
      // Enter toggles the focused step. Space is left to the transport (play and stop), as in FL:
      // a step clicked with the mouse keeps focus, and Space must still play (cross-check finding 14).
      e.preventDefault();
      onCommit([{ step: focusIndex, on: !(steps[focusIndex] ?? false) }]);
    }
  };

  return (
    <div
      ref={row}
      className="steprow"
      role="group"
      aria-label={`${name} steps`}
      style={{ "--ch": color } as CSSProperties}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finish}
      onPointerCancel={finish}
      onPointerLeave={() => hoverStep(null)}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={onKeyDown}
    >
      {steps.map((_, i) => {
        const on = shown(i);
        return (
          <button
            key={i}
            ref={(el) => {
              buttons.current[i] = el;
            }}
            className="step"
            data-step={i}
            data-on={on || undefined}
            data-alt={Math.floor(i / 4) % 2 === 1 || undefined}
            data-group-start={(i > 0 && i % 4 === 0) || undefined}
            data-current={current === i || undefined}
            data-mark={marks?.has(i) || undefined}
            style={
              {
                ...(marks?.has(i) ? { "--mark": marks.get(i) } : {}),
                // Fill height: full at the default velocity (100) and above; a quarter at the lowest.
                ...(on && velOf(i) !== null ? { "--vel": String(Math.min(1, 0.25 + (0.75 * velOf(i)!) / 100)) } : {}),
              } as CSSProperties
            }
            aria-pressed={on}
            aria-label={`${name} step ${i + 1}`}
            tabIndex={i === focusIndex ? 0 : -1}
            disabled={disabled}
            onFocus={() => setFocusIndex(i)}
            {...hint(
              `${name} · step ${i + 1} · ${on ? (velOf(i) !== null ? `velocity ${velOf(i)}` : "on") : "off"}`,
              on && onVelocity ? "click to toggle · drag to paint · right-click to clear · wheel for velocity (Shift: fine)" : "click to toggle · drag to paint · right-click to clear",
            )}
          />
        );
      })}
    </div>
  );
}

function stepAt(target: EventTarget | null): number | null {
  if (!(target instanceof Element)) return null;
  const el = target.closest<HTMLElement>("[data-step]");
  return el ? Number(el.dataset.step) : null;
}
