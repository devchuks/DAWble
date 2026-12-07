import type { CSSProperties, MouseEvent, ReactNode } from "react";
import { hint } from "./hint";

interface ToolButtonProps {
  label: string;
  /** Single-letter shortcut shown on the button. */
  shortcut?: string;
  /** A shortcut named in the hint bar only (keeps an icon button small). */
  shortcutHint?: string;
  glyph?: ReactNode;
  active?: boolean;
  disabled?: boolean;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
  hintKeys?: string;
  /** A colour for an on/off button: its icon (faint when off), and its fill when on. */
  accent?: string;
  /** Glyph and shortcut only (FL Studio's tool strip); the name is spoken and shown in the hint bar. */
  compact?: boolean;
  /**
   * For important compact buttons: also show the name in words when the screen is wide enough
   * ("wide": from 1500 px, "wider": from 1800 px). Otherwise the hover tooltip names it.
   */
  words?: "wide" | "wider";
}

/** A button with an icon, and its name unless compact (then the name is in the hint bar). Active state is an outline. */
export function ToolButton({ label, shortcut, shortcutHint, glyph, active, disabled, onClick, hintKeys, compact, words, accent }: ToolButtonProps) {
  const keys = shortcut ?? shortcutHint;
  return (
    <button
      className="toolbtn"
      data-compact={compact || undefined}
      data-accent={accent ? "" : undefined}
      style={accent ? ({ "--accent": accent } as CSSProperties) : undefined}
      aria-label={compact ? label : undefined}
      aria-keyshortcuts={keys}
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
      {...hint(keys ? `${label} (${keys})` : label, hintKeys)}
    >
      {glyph}
      {!compact && <span>{label}</span>}
      {compact && words && (
        <span className="toolbtn-label" data-words={words}>
          {label}
        </span>
      )}
      {shortcut && <kbd className="toolbtn-key">{shortcut}</kbd>}
    </button>
  );
}

/** Icon-only transport button; the label is spoken and shown in the hint bar. */
export function TransportButton(props: {
  label: string;
  glyph: ReactNode;
  active?: boolean;
  record?: boolean;
  onClick: () => void;
  shortcut?: string;
}) {
  return (
    <button
      className="transportbtn"
      data-record={props.record || undefined}
      aria-label={props.label}
      aria-pressed={props.active}
      onClick={props.onClick}
      {...hint(props.shortcut ? `${props.label} (${props.shortcut})` : props.label)}
    >
      {props.glyph}
    </button>
  );
}
