/**
 * A partner's pointer: an arrow in their colour with their name beside it (outline = person).
 * Canvas editors draw it with drawPartnerCursor; DOM panels (Sequencer, Mixer) use useCursorOverlay.
 */
import { useLayoutEffect, useRef, type RefObject } from "react";

/** The arrow, tip at (0, 0), 11 × 17 px. */
const ARROW: readonly (readonly [number, number])[] = [
  [0, 0],
  [0, 14],
  [3.5, 10.6],
  [6, 16.5],
  [8.4, 15.4],
  [5.9, 9.8],
  [10.6, 9.8],
];
const ARROW_PATH = `M${ARROW.map(([x, y]) => `${x} ${y}`).join(" L")} Z`;

/** Draws a partner's cursor with its tip at (x, y), in CSS pixels. */
export function drawPartnerCursor(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  color: string,
  ink: string,
  outline: string,
  font: string,
  name: string,
) {
  ctx.save();
  ctx.translate(Math.round(x) + 0.5, Math.round(y) + 0.5);
  ctx.beginPath();
  ARROW.forEach(([ax, ay], i) => (i ? ctx.lineTo(ax, ay) : ctx.moveTo(ax, ay)));
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.strokeStyle = outline;
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.font = `600 10px ${font}`;
  ctx.textBaseline = "middle";
  const w = Math.ceil(ctx.measureText(name).width) + 8;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(10, 14, w, 14, 3);
  ctx.fill();
  ctx.fillStyle = ink;
  ctx.fillText(name, 14, 21.5);
  ctx.restore();
}

export interface CursorSpot {
  readonly key: string | number;
  readonly name: string;
  /** A CSS colour, e.g. "var(--pr-cyan)". */
  readonly color: string;
  /** Screen position of the tip (client coordinates). */
  readonly clientX: number;
  readonly clientY: number;
}

/**
 * Partners' cursors over a DOM panel. The overlay covers `area` (clipped to it) and is placed in
 * `host` (position: relative), so it follows scrolling inside `area` and resizing. `spots` measures
 * the DOM, so it runs after layout, again on scroll and resize.
 */
export function useCursorOverlay(
  host: RefObject<HTMLElement | null>,
  area: RefObject<HTMLElement | null>,
  spots: () => readonly CursorSpot[],
) {
  const spotsNow = useRef(spots);
  const updateNow = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    spotsNow.current = spots;
    updateNow.current();
  }, [spots]);
  useLayoutEffect(() => {
    const h = host.current;
    const a = area.current;
    if (!h || !a) return;
    const layer = document.createElement("div");
    layer.className = "partnercursors";
    layer.setAttribute("aria-hidden", "true");
    h.appendChild(layer);
    const nodes = new Map<string | number, HTMLDivElement>();
    const update = () => {
      const hr = h.getBoundingClientRect();
      const ar = a.getBoundingClientRect();
      Object.assign(layer.style, {
        left: `${ar.left - hr.left}px`,
        top: `${ar.top - hr.top}px`,
        width: `${ar.width}px`,
        height: `${ar.height}px`,
      });
      const list = spotsNow.current();
      const keep = new Set(list.map((s) => s.key));
      for (const [key, node] of nodes)
        if (!keep.has(key)) {
          node.remove();
          nodes.delete(key);
        }
      for (const s of list) {
        let node = nodes.get(s.key);
        if (!node) {
          node = document.createElement("div");
          node.className = "partnercursor";
          node.innerHTML = `<svg width="12" height="18" viewBox="-0.5 -0.5 12 18"><path d="${ARROW_PATH}"/></svg><span></span>`;
          layer.appendChild(node);
          nodes.set(s.key, node);
        }
        node.dataset.name = s.name;
        node.style.setProperty("--person", s.color);
        node.style.transform = `translate(${Math.round(s.clientX - ar.left)}px, ${Math.round(s.clientY - ar.top)}px)`;
        node.querySelector("span")!.textContent = s.name;
      }
    };
    updateNow.current = update;
    update();
    a.addEventListener("scroll", update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(a);
    return () => {
      a.removeEventListener("scroll", update);
      observer.disconnect();
      layer.remove();
      updateNow.current = () => {};
    };
  }, [host, area]);
}
