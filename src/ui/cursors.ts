/**
 * Mouse cursors that show the tool, as FL Studio's do: a pencil to draw, a brush to paint, an
 * eraser to delete, a muted note to mute, a knife to slice. Each is DAWble's own tool glyph
 * (src/ui/icons.tsx) drawn white with a black outline, so it reads on every theme; the hot spot
 * is the tip that acts. Over a note or clip the usual move and resize arrows show instead.
 * (Before 28 Nov 2026 the editors used a crosshair everywhere.)
 */

/** Glyph paths on a 16-unit grid, as in icons.tsx. */
const SHAPES = {
  pencil: ["M3 13l.75-3.25L10.5 3l2.5 2.5-6.75 6.75z", "M9 4.5 11.5 7"],
  brush: ["M13 3 8 8", "M8.5 7.5 9.5 8.5", "M7.25 8.75c-1.5-.5-3 .5-3 2.25 0 1.25-.75 1.75-1.5 2 2.5.75 5.25 0 5-2.5z"],
  eraser: ["M6.25 13.25 2.75 9.75 9.5 3l3.75 3.75-6.5 6.5z", "M6 6.5 9.75 10.25", "M6.25 13.25H13"],
  mute: ["M2.75 5.75h10.5v4.5H2.75z", "M3 13 13 3"],
  knife: ["M8 1.5v13", "M5.5 4h5"],
} as const;

/** Where the tool acts, in the 16-unit grid. */
const HOT: Record<keyof typeof SHAPES, [number, number]> = {
  pencil: [3, 13],
  brush: [2.75, 13],
  eraser: [4, 12],
  mute: [8, 8],
  knife: [8, 8],
};

const SIZE = 24;
const cache = new Map<string, string>();

function cursorFor(shape: keyof typeof SHAPES, fallback: string): string {
  let css = cache.get(shape);
  if (!css) {
    const paths = SHAPES[shape];
    const draw = (stroke: string, width: number) =>
      paths.map((d) => `<path d='${d}' fill='none' stroke='${stroke}' stroke-width='${width}' stroke-linejoin='round' stroke-linecap='round'/>`).join("");
    // Scaled from the 16 grid to 24 px with a margin for the outline.
    const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='${SIZE}' height='${SIZE}' viewBox='-2 -2 20 20'>${draw("black", 3.2)}${draw("white", 1.5)}</svg>`;
    const [hx, hy] = HOT[shape];
    const scale = SIZE / 20;
    css = `url("data:image/svg+xml,${encodeURIComponent(svg)}") ${Math.round((hx + 2) * scale)} ${Math.round((hy + 2) * scale)}, ${fallback}`;
    cache.set(shape, css);
  }
  return css;
}

export type ToolCursor = "draw" | "paint" | "delete" | "mute" | "slice" | "select" | "slip";

/** The cursor over empty grid for a tool. */
export function toolCursor(tool: ToolCursor): string {
  switch (tool) {
    case "draw":
      return cursorFor("pencil", "crosshair");
    case "paint":
      return cursorFor("brush", "crosshair");
    case "delete":
      return cursorFor("eraser", "pointer");
    case "mute":
      return cursorFor("mute", "pointer");
    case "slice":
      return cursorFor("knife", "col-resize");
    case "select":
      return "default";
    case "slip":
      return "ew-resize";
  }
}
