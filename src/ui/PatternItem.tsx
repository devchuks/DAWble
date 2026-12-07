import { useState, type CSSProperties } from "react";
import { MAX_PATTERN_TICKS, STEP_TICKS } from "../../shared/schema";
import type { PatternSnapshot } from "../../shared/doc";
import { hint } from "./hint";
import { Menu } from "./Menu";
import { ColorPicker } from "./ColorPicker";

/** The drag data type of a pattern dragged from the list (onto the Arrangement). */
export const PATTERN_DRAG = "application/x-dawble-pattern";

interface PatternItemProps {
  pattern: PatternSnapshot;
  index: number;
  selected: boolean;
  /** Presence colour (CSS var) of a partner viewing this pattern, if any. */
  partnerColor?: string | null;
  partnerName?: string | null;
  onSelect: () => void;
  onRename: (name: string) => void;
  onDuplicate: () => void;
  onDelete: () => void;
  /** FL Studio's "Split by channel"; only offered when the pattern uses two or more channels. */
  onSplit: () => void;
  /** The pattern's colour (the Arrangement's clips show it); null removes it. */
  onColor: (color: number | null) => void;
  /** A channel's colour slot (--ch-N), or undefined for a deleted or unknown channel. */
  colorOf: (ch: number) => number | undefined;
}

/** One entry in the pattern list: number, name, a note preview, and where your partner is. */
export function PatternItem(props: PatternItemProps) {
  const { pattern, index, selected, partnerColor, partnerName } = props;
  const [renaming, setRenaming] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [picking, setPicking] = useState<{ x: number; y: number } | null>(null);
  const first = pattern.color ?? pattern.notes.map((n) => props.colorOf(n.note.ch)).find((c) => c !== undefined);
  const chip = first === undefined ? "var(--line-strong)" : `var(--ch-${first})`;

  return (
    <div
      className="patternitem"
      data-selected={selected || undefined}
      style={{ "--chip": chip, "--partner": partnerColor ?? undefined } as CSSProperties}
    >
      {renaming ? (
        <input
          className="patternitem-rename"
          aria-label="Pattern name"
          autoFocus
          defaultValue={pattern.name}
          onFocus={(e) => e.currentTarget.select()}
          onBlur={(e) => {
            props.onRename(e.currentTarget.value);
            setRenaming(false);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
            if (e.key === "Escape") setRenaming(false);
          }}
        />
      ) : (
        <button
          className="patternitem-main"
          aria-current={selected || undefined}
          onClick={props.onSelect}
          onDoubleClick={() => setRenaming(true)}
          draggable
          onDragStart={(e) => {
            e.dataTransfer.setData(PATTERN_DRAG, pattern.id);
            e.dataTransfer.effectAllowed = "copy";
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            setMenu({ x: e.clientX, y: e.clientY });
          }}
          {...hint(
            `${pattern.name} · ${pattern.lengthSteps / 16} bar${pattern.lengthSteps > 16 ? "s" : ""} · ${pattern.notes.length} notes`,
            "click to edit · double-click to rename · drag onto the Arrangement to place it · right-click for menu",
          )}
        >
          <span className="patternitem-num num">{String(index + 1).padStart(2, "0")}</span>
          <span className="patternitem-chip" />
          <span className="patternitem-name">{pattern.name}</span>
          <PatternPreview pattern={pattern} colorOf={props.colorOf} />
        </button>
      )}
      {partnerColor && (
        <span className="patternitem-partner" title={partnerName ?? undefined} aria-label={`${partnerName ?? "Partner"} is here`} />
      )}
      {menu && (
        <Menu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[
            { label: "Rename", run: () => setRenaming(true) },
            { label: "Duplicate", run: props.onDuplicate },
            { label: "Colour", run: () => setPicking(menu) },
            {
              label: "Split by channel",
              run: props.onSplit,
              disabled: new Set(pattern.notes.map((n) => n.note.ch)).size < 2,
            },
            { label: "Delete", run: props.onDelete },
          ]}
        />
      )}
      {picking && (
        <ColorPicker x={picking.x} y={picking.y} label={`${pattern.name} colour`} value={pattern.color} onPick={props.onColor} onClose={() => setPicking(null)} />
      )}
    </div>
  );
}

/** Tiny piano-roll preview with real pitches, coloured by channel. */
function PatternPreview({ pattern, colorOf }: { pattern: PatternSnapshot; colorOf: (ch: number) => number | undefined }) {
  const length = Math.min(MAX_PATTERN_TICKS, pattern.lengthSteps * STEP_TICKS);
  const visible = pattern.notes.filter((n) => n.note.tick < length && colorOf(n.note.ch) !== undefined);
  if (!visible.length) return <span className="patternitem-preview" />;
  const pitches = visible.map((n) => n.note.pitch);
  const lo = Math.min(...pitches);
  const span = Math.max(1, Math.max(...pitches) - lo);
  return (
    <svg className="patternitem-preview" viewBox="0 0 48 12" preserveAspectRatio="none" aria-hidden="true">
      {visible.map(({ id, note }) => (
        <rect
          key={id}
          x={(note.tick / length) * 48}
          y={10 - ((note.pitch - lo) / span) * 9}
          width={Math.max(0.8, (Math.min(note.len, length - note.tick) / length) * 48)}
          height={1.5}
          style={{ fill: `var(--ch-${colorOf(note.ch)})` }}
        />
      ))}
    </svg>
  );
}
