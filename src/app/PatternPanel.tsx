import { useMemo, useState } from "react";
import { BIN_DAYS } from "../../shared/schema";
import { liveChannels, type PatternSnapshot, type ProjectSnapshot } from "../../shared/doc";
import type { Commands } from "../../shared/commands";
import { PatternItem } from "../ui/PatternItem";
import { hint } from "../ui/hint";
import { HideGlyph, PatternsGlyph, PlusGlyph } from "../ui/icons";
import type { Peer } from "../collab/presence";

const DAY_MS = 24 * 60 * 60 * 1000;

interface PatternPanelProps {
  snapshot: ProjectSnapshot;
  live: readonly PatternSnapshot[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onDelete: (id: string) => void;
  /** Split by channel (FL Studio): the parent selects the first new pattern and says what happened. */
  onSplit: (id: string) => void;
  /** Collapsed to a narrow strip; remembered on this browser. */
  collapsed: boolean;
  onCollapsed: (collapsed: boolean) => void;
  peers: readonly Peer[];
  commands: Commands;
}

export function PatternPanel({
  snapshot,
  live,
  selectedId,
  onSelect,
  onDelete,
  onSplit,
  collapsed,
  onCollapsed,
  peers,
  commands,
}: PatternPanelProps) {
  const [binOpen, setBinOpen] = useState(false);
  const colorOf = useMemo(() => {
    const colors = new Map(liveChannels(snapshot.channels).map((c) => [c.ch, c.color]));
    return (ch: number) => colors.get(ch);
  }, [snapshot.channels]);
  const binned = snapshot.patterns.filter((p) => p.deleted !== null);
  if (collapsed)
    return (
      <nav className="patternpanel-strip" aria-label="Patterns">
        <button
          className="toolbtn"
          onClick={() => onCollapsed(false)}
          {...hint(`Patterns · ${live.length}`, "click to show the pattern list")}
        >
          <PatternsGlyph />
          {live.length}
        </button>
      </nav>
    );
  return (
    <nav className="panel patternpanel" aria-label="Patterns">
      <div className="panel-head">
        <h2>Patterns</h2>
        <span className="panel-spacer" />
        <button
          className="toolbtn"
          onClick={() => {
            const id = commands.createPattern();
            if (id) onSelect(id);
          }}
          {...hint("New pattern", "adds an empty pattern and selects it")}
        >
          <PlusGlyph />
          New
        </button>
        <button
          className="toolbtn"
          onClick={() => onCollapsed(true)}
          aria-label="Hide"
          {...hint("Hide the pattern list", "it folds into a strip at the right edge")}
        >
          <HideGlyph />
        </button>
      </div>
      <div className="patternpanel-list">
        {live.map((p, i) => {
          const here = peers.find((peer) => peer.presence.view.patternId === p.id);
          return (
            <PatternItem
              key={p.id}
              pattern={p}
              index={i}
              selected={p.id === selectedId}
              partnerColor={here ? `var(--${here.color})` : null}
              partnerName={here?.presence.user.name ?? null}
              onSelect={() => onSelect(p.id)}
              onRename={(name) => commands.renamePattern(p.id, name)}
              onDuplicate={() => {
                const id = commands.duplicatePattern(p.id);
                if (id) onSelect(id);
              }}
              onDelete={() => onDelete(p.id)}
              onSplit={() => onSplit(p.id)}
              onColor={(color) => commands.setPatternColor(p.id, color)}
              colorOf={colorOf}
            />
          );
        })}
        {!live.length && <p className="panel-empty">No patterns. Click New to add one.</p>}
      </div>
      <div className="patternpanel-bin">
        <button
          className="patternpanel-bintoggle"
          aria-expanded={binOpen}
          onClick={() => setBinOpen((o) => !o)}
          {...hint(
            `Bin · ${binned.length} pattern${binned.length === 1 ? "" : "s"}`,
            `deleted patterns are kept for ${BIN_DAYS} days`,
          )}
        >
          <span>Bin</span>
          <span className="num">{binned.length}</span>
          <span
            className="patternpanel-chevron"
            data-open={binOpen || undefined}
            aria-hidden="true"
          />
        </button>
        {binOpen && (
          <ul className="patternpanel-binlist">
            {binned.map((p) => (
              <li key={p.id}>
                <span className="patternpanel-binname">{p.name}</span>
                <span className="patternpanel-days num">{daysLeft(p.deleted!)}d</span>
                <button
                  className="toolbtn"
                  onClick={() => {
                    commands.restorePattern(p.id);
                    onSelect(p.id);
                  }}
                  {...hint(
                    `Restore ${p.name}`,
                    `${daysLeft(p.deleted!)} days until it is removed for good`,
                  )}
                >
                  Restore
                </button>
              </li>
            ))}
            {!binned.length && <li className="panel-empty">Empty.</li>}
          </ul>
        )}
      </div>
    </nav>
  );
}

function daysLeft(deleted: number) {
  return Math.max(0, BIN_DAYS - Math.floor((Date.now() - deleted) / DAY_MS));
}
