/**
 * A small colour picker on the page (a pattern's colour): the channel colours and None. Closes on
 * outside click, Escape, or picking. Arrow keys move between the swatches.
 */
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { CHANNEL_COLORS } from "../../shared/schema";
import { CloseGlyph } from "./icons";

export function ColorPicker({ x, y, label, value, onPick, onClose }: {
  x: number;
  y: number;
  label: string;
  value: number | null;
  onPick: (color: number | null) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const outside = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) close.current();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") close.current();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", key);
    (ref.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]') ?? ref.current?.querySelector<HTMLButtonElement>("button"))?.focus();
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", key);
    };
  }, []);
  const pick = (c: number | null) => {
    onPick(c);
    onClose();
  };
  return createPortal(
    <div
      ref={ref}
      className="menu colorpicker"
      role="radiogroup"
      aria-label={label}
      style={{ left: Math.min(x, window.innerWidth - 180), top: Math.min(y, window.innerHeight - 120) }}
      onKeyDown={(e) => {
        const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 6, ArrowUp: -6 }[e.key];
        if (!step) return;
        e.preventDefault();
        const buttons = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button")];
        const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
        buttons[Math.min(buttons.length - 1, Math.max(0, i + step))]?.focus();
      }}
    >
      <div className="colorpicker-swatches">
        {Array.from({ length: CHANNEL_COLORS }, (_, c) => (
          <button
            key={c}
            role="radio"
            aria-checked={value === c}
            aria-label={`Colour ${c + 1}`}
            className="chset-color"
            style={{ background: `var(--ch-${c})` }}
            onClick={() => pick(c)}
          />
        ))}
      </div>
      <button role="radio" aria-checked={value === null} className="colorpicker-none" onClick={() => pick(null)}>
        <CloseGlyph /> No colour
      </button>
    </div>,
    document.body,
  );
}
