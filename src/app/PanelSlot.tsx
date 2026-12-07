/**
 * Where a panel lives: docked in the editor stack, or floating over the studio as a window you
 * drag by its title bar and resize from its edges and corner (docs/09-ui-design.md, "Dock or
 * float"). The panel inside is the same element either way, so floating or docking it keeps its
 * zoom, scroll and selection.
 */
import { useRef, type CSSProperties, type PointerEvent, type ReactNode } from "react";
import { ToolButton } from "../ui/ToolButton";
import { CloseGlyph, DockGlyph, FloatGlyph, MaximiseGlyph, RestoreGlyph } from "../ui/icons";
import { hint } from "../ui/hint";

export interface FloatRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly allowPartial?: true;
}

export interface FloatBounds {
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export const MIN_FLOAT_W = 360;
export const MIN_FLOAT_H = 180;
/** Fits a new window within the workspace. */
export function clampRect(r: FloatRect, vw: number, vh: number): FloatRect {
  const w = Math.min(Math.max(MIN_FLOAT_W, r.w), vw);
  const h = Math.min(Math.max(MIN_FLOAT_H, r.h), vh);
  return {
    w,
    h,
    x: Math.min(Math.max(0, r.x), Math.max(0, vw - w)),
    y: Math.min(Math.max(0, r.y), Math.max(0, vh - h)),
  };
}

/** Fits the displayed size and keeps enough title bar visible to drag a partial window back. */
export function visibleFloatRect(r: FloatRect, { top, width, height }: FloatBounds): FloatRect {
  const fitted = clampRect({ ...r, y: r.y - top }, width, height);
  if (!r.allowPartial) return { ...fitted, y: fitted.y + top };
  const { w, h } = fitted;
  const grabWidth = Math.min(200, w, width);
  const grabHeight = Math.min(24, height);
  const x = Math.min(width - grabWidth, Math.max(grabWidth - w, r.x));
  const y = Math.min(height - grabHeight, Math.max(-Math.min(8, height - grabHeight), r.y - top));
  const partial = x < 0 || x + w > width || y < 0 || y + h > height;
  return { x, y: y + top, w, h, ...(partial ? { allowPartial: true } : {}) };
}

type Edge = "move" | "e" | "s" | "se" | "w" | "sw";

interface PanelSlotProps {
  /** Grid row in the docked stack (explicit, so a floating panel leaves the others in place). */
  row: number;
  /** Not shown (hidden with its top-bar button, or another panel is maximised). */
  hidden: boolean;
  /** Where the window is while floating; null when docked. */
  float: FloatRect | null;
  bounds: FloatBounds;
  /** Stacking order among all panels, docked and floating (a click brings one to the top). */
  z: number;
  /** Maximised: a docked panel takes the whole stack; a floating one fills the editor area. */
  maximised: boolean;
  /** Double-click on the title bar (as in Windows). */
  onToggleMaximise: () => void;
  /** The panel on top: its title bar is drawn as the active window's. */
  active: boolean;
  onFront: () => void;
  /**
   * Dragging a docked panel, or a maximised floating one, by its title bar: it becomes a floating
   * window at this rect (no longer maximised).
   */
  onUndock?: (rect: FloatRect) => void;
  /** Called while dragging; `final` once on release (save it then). */
  onFloatChange: (rect: FloatRect, final: boolean) => void;
  children: ReactNode;
}

/** Controls inside the title bar that keep their own pointer behaviour. */
const INTERACTIVE = "button, select, input, label, a, [role=slider], [role=group]";

export function PanelSlot({ row, hidden, float, bounds, z, maximised, onToggleMaximise, active, onFront, onUndock, onFloatChange, children }: PanelSlotProps) {
  /** A floating window that is maximised: fills the editor area; dragging its title restores it. */
  const filling = float !== null && maximised;
  /** The last press was on the title bar (outside its controls): a double-click there maximises. */
  const onTitle = useRef(false);
  const drag = useRef<{ edge: Edge; x: number; y: number; start: FloatRect } | null>(null);
  const last = useRef<FloatRect | null>(null);
  /** A press on a docked panel's title bar: once it moves a few pixels, the panel floats (Windows' tear-off). */
  const pending = useRef<{ x: number; y: number; id: number } | null>(null);
  const tearOff = (e: PointerEvent<HTMLElement>) => {
    const p = pending.current;
    if (!p || !onUndock || Math.hypot(e.clientX - p.x, e.clientY - p.y) < 6) return false;
    pending.current = null;
    const r = e.currentTarget.getBoundingClientRect();
    // A maximised window goes back to its own size; a docked panel takes about its docked size.
    const w = float ? float.w : Math.max(MIN_FLOAT_W, Math.min(r.width, 960));
    const h = float ? float.h : Math.max(MIN_FLOAT_H, Math.min(r.height, 520));
    // Keep the grabbed point under the pointer.
    const ox = Math.min(p.x - r.left, w - 40);
    const oy = p.y - r.top;
    const rect = visibleFloatRect({ x: e.clientX - ox, y: e.clientY - oy, w, h, allowPartial: true }, bounds);
    onUndock(rect);
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { edge: "move", x: e.clientX, y: e.clientY, start: rect };
    last.current = rect;
    return true;
  };

  const begin = (edge: Edge, e: PointerEvent<HTMLElement>) => {
    if (!float || filling || e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { edge, x: e.clientX, y: e.clientY, start: float };
  };
  const move = (e: PointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    const s = d.start;
    let raw: FloatRect;
    if (d.edge === "move") raw = { ...s, x: s.x + dx, y: s.y + dy, allowPartial: true };
    else {
      const left = d.edge === "w" || d.edge === "sw";
      const w = Math.max(MIN_FLOAT_W, s.w + (left ? -dx : d.edge === "s" ? 0 : dx));
      const h = d.edge === "e" || d.edge === "w" ? s.h : Math.max(MIN_FLOAT_H, s.h + dy);
      raw = { ...s, x: left ? s.x + s.w - w : s.x, w, h };
    }
    const next = visibleFloatRect(raw, bounds);
    last.current = next;
    onFloatChange(next, false);
  };
  const end = () => {
    const d = drag.current;
    drag.current = null;
    if (d && last.current) onFloatChange(last.current, true);
    last.current = null;
  };

  const style: CSSProperties = filling
    ? { position: "absolute", inset: 0, zIndex: 20 + z }
    : float
    ? { position: "fixed", left: float.x, top: float.y, width: float.w, height: float.h, zIndex: 20 + z }
    : // Docked panels take part in the stacking too, so a clicked one comes up over a floating window.
      { gridRow: row, position: "relative", zIndex: 20 + z };

  return (
    <div
      className="studio-slot"
      data-floating={float ? true : undefined}
      data-maximised={filling || undefined}
      data-hidden={hidden || undefined}
      data-active={active || undefined}
      style={style}
      onPointerDownCapture={(e) => {
        // Like a window: a click anywhere in the panel brings it to the top.
        onFront();
        const target = e.target as HTMLElement;
        onTitle.current = !!target.closest(".panel-head") && !target.closest(INTERACTIVE);
        if (!float || filling) {
          // Dragging a docked panel by its title bar floats it.
          if (e.button === 0 && onUndock && target.closest(".panel-head") && !target.closest(INTERACTIVE))
            pending.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
          return;
        }
        // The title bar moves the window, except where it has its own controls.
        if (target.closest(".panel-head") && !target.closest(INTERACTIVE)) begin("move", e);
      }}
      onPointerMove={(e) => {
        if (pending.current && tearOff(e)) return;
        move(e);
      }}
      onPointerUp={() => {
        pending.current = null;
        end();
      }}
      onPointerCancel={() => {
        pending.current = null;
        end();
      }}
      onDoubleClick={() => {
        // Checked at the press: while a window is dragged, the pointer is captured by this slot.
        if (onTitle.current) onToggleMaximise();
      }}
    >
      {children}
      {float && !filling && (
        <>
          <div className="float-edge float-edge-e" aria-hidden="true" onPointerDown={(e) => begin("e", e)} />
          <div className="float-edge float-edge-w" aria-hidden="true" onPointerDown={(e) => begin("w", e)} />
          <div className="float-edge float-edge-s" aria-hidden="true" onPointerDown={(e) => begin("s", e)} />
          <div className="float-edge float-edge-sw" aria-hidden="true" onPointerDown={(e) => begin("sw", e)} />
          <div
            className="float-edge float-edge-se"
            aria-hidden="true"
            data-hint="Resize"
            data-hint-keys="drag to resize this window"
            onPointerDown={(e) => begin("se", e)}
          />
        </>
      )}
    </div>
  );
}

/** What a panel needs to show its Float/Dock and Maximise buttons. */
export interface WindowControls {
  maximised: boolean;
  onMaximise: () => void;
  floating: boolean;
  onFloat: () => void;
  /** The panel's name, for the close button's label. */
  name: string;
  /** Hides the panel (the last one too, as in FL); its top-bar button opens it again. */
  onClose: () => void;
}

/** Float/Dock, Maximise and Close, at the right of a panel's title bar (docked or floating). */
export function WindowButtons({ win, shortcut }: { win: WindowControls; shortcut: string }) {
  return (
    <>
      <ToolButton
        label={win.floating ? "Dock" : "Float"}
        glyph={win.floating ? <DockGlyph /> : <FloatGlyph />}
        compact
        onClick={win.onFloat}
        hintKeys={win.floating ? "put this panel back in the stack" : "take this panel out as a window you can move and resize"}
      />
      <ToolButton
        label={win.maximised ? "Restore" : "Maximise"}
        glyph={win.maximised ? <RestoreGlyph /> : <MaximiseGlyph />}
        compact
        shortcutHint={shortcut}
        onClick={win.onMaximise}
        hintKeys="double-click the title bar does the same"
      />
      <button
        className="toolbtn panel-close"
        aria-label={`Close ${win.name}`}
        onClick={win.onClose}
        {...hint(`Close ${win.name}`, `open it again with the ${win.name} button at the top`)}
      >
        <CloseGlyph />
      </button>
    </>
  );
}
