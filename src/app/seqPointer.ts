/**
 * Sequencer pointers in content coordinates (shared/presence.ts PresencePointer): a channel row,
 * a step position along it (fractional; below 0 is the name column) and 0–1 down the row. Steps
 * are buttons with gaps between groups of four, so positions go through each button's own box.
 */
import { POINTER_NAME_STEPS } from "../../shared/presence";

interface Box {
  readonly left: number;
  readonly right: number;
}

/** Each step's box along the row, from its buttons, or spread over the preview for note rows. */
function stepBoxes(row: HTMLElement): Box[] {
  const buttons = [...row.querySelectorAll<HTMLElement>(".step")];
  if (buttons.length) return buttons.map((b) => b.getBoundingClientRect());
  const area = row.querySelector<HTMLElement>(".notepreview");
  const count = Number(row.dataset.steps) || 16;
  if (!area) return [];
  const r = area.getBoundingClientRect();
  const w = r.width / count;
  return Array.from({ length: count }, (_, i) => ({ left: r.left + i * w, right: r.left + (i + 1) * w }));
}

/** The step position under clientX: step i spans from its box's left to the next box's left. */
export function stepOfX(boxes: readonly Box[], clientX: number): number {
  const n = boxes.length;
  if (!n) return 0;
  const pitch = n > 1 ? boxes[1]!.left - boxes[0]!.left : boxes[0]!.right - boxes[0]!.left;
  if (clientX < boxes[0]!.left) return Math.max(-POINTER_NAME_STEPS, (clientX - boxes[0]!.left) / pitch);
  for (let i = 0; i < n; i++) {
    const end = i + 1 < n ? boxes[i + 1]!.left : boxes[i]!.right;
    if (clientX < end) return i + (clientX - boxes[i]!.left) / (end - boxes[i]!.left);
  }
  return n;
}

/** The inverse of stepOfX. */
export function xOfStep(boxes: readonly Box[], step: number): number {
  const n = boxes.length;
  if (!n) return 0;
  const pitch = n > 1 ? boxes[1]!.left - boxes[0]!.left : boxes[0]!.right - boxes[0]!.left;
  if (step < 0) return boxes[0]!.left + step * pitch;
  const i = Math.min(n - 1, Math.floor(step));
  const end = i + 1 < n ? boxes[i + 1]!.left : boxes[i]!.right;
  return boxes[i]!.left + Math.min(1, step - i) * (end - boxes[i]!.left);
}

/** Where a pointer is in the Sequencer's rows, or null when it is not over a channel row. */
export function seqPointerAt(target: Element | null, clientX: number, clientY: number) {
  const row = target?.closest<HTMLElement>(".seqrow[data-ch]");
  if (!row) return null;
  const r = row.getBoundingClientRect();
  return { ch: Number(row.dataset.ch), x: stepOfX(stepBoxes(row), clientX), y: r.height ? (clientY - r.top) / r.height : 0 };
}

/** Screen position of a partner's Sequencer pointer, or null if that row isn't shown here. */
export function seqPointToClient(rows: HTMLElement, ch: number, x: number, y: number) {
  const row = rows.querySelector<HTMLElement>(`.seqrow[data-ch="${ch}"]`);
  if (!row) return null;
  const r = row.getBoundingClientRect();
  return { clientX: xOfStep(stepBoxes(row), x), clientY: r.top + y * r.height };
}
