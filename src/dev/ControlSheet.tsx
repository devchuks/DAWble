/**
 * Development-only page at /dev/ui: every control in every state, wired to a real local
 * Y.Doc through the shared commands, so controls are reviewed before any editor uses them.
 */
import { useEffect, useMemo, useState, useSyncExternalStore, type CSSProperties } from "react";
import * as Y from "yjs";
import "./sheet.css";
import { BUILTIN_CHANNELS, PPQ, STEP_TICKS, BPM_DEFAULT, type ChannelIndex } from "../../shared/schema";
import { readProject, seedProject, type ProjectSnapshot } from "../../shared/doc";
import { createCommands } from "../../shared/commands";
import { createUndoManager } from "../../shared/undo";
import { PRESENCE_COLORS } from "../../shared/presence";
import { StepRow } from "../ui/StepRow";
import { MuteLight } from "../ui/MuteLight";
import { NumericField } from "../ui/NumericField";
import { ToolButton, TransportButton } from "../ui/ToolButton";
import { PatternItem } from "../ui/PatternItem";
import { HintBar } from "../ui/HintBar";
import { announce } from "../ui/hint";
import { ConnectionStatus, PositionReadout, PresenceChip, type ConnectionState } from "../ui/StatusControls";
import {
  DrawGlyph,
  LoopGlyph,
  PauseGlyph,
  PlayGlyph,
  RecordGlyph,
  SelectGlyph,
  StopGlyph,
  ToStartGlyph,
} from "../ui/icons";

function useLocalProject() {
  const { commands, undo, store } = useMemo(() => {
    const doc = new Y.Doc();
    seedProject(doc, "p1", 0);
    const commands = createCommands(doc);
    // Sample content written through the same commands the editors will use.
    commands.renamePattern("p1", "Drums");
    commands.setSteps("p1", 0, [0, 4, 8, 12].map((step) => ({ step, on: true })));
    commands.setSteps("p1", 1, [4, 12].map((step) => ({ step, on: true })));
    commands.setSteps("p1", 2, [2, 6, 10, 14].map((step) => ({ step, on: true })));
    const bass = commands.createPattern("808 line")!;
    [36, 36, 43, 34].forEach((pitch, i) =>
      commands.addNote(bass, { ch: 3, tick: i * 4 * STEP_TICKS, len: 3 * STEP_TICKS, pitch }),
    );
    const keys = commands.createPattern("Keys")!;
    [60, 63, 67, 70].forEach((pitch) => commands.addNote(keys, { ch: 4, tick: 0, len: 8 * STEP_TICKS, pitch }));
    const undo = createUndoManager(doc);
    // Minimal store for this page; the real ProjectStore shares unchanged parts between snapshots.
    let snapshot: ProjectSnapshot = readProject(doc);
    const listeners = new Set<() => void>();
    doc.on("update", () => {
      snapshot = readProject(doc);
      listeners.forEach((l) => l());
    });
    const store = {
      subscribe: (l: () => void) => {
        listeners.add(l);
        return () => {
          listeners.delete(l);
        };
      },
      get: () => snapshot,
    };
    return { commands, undo, store };
  }, []);

  const snapshot = useSyncExternalStore(store.subscribe, store.get);
  return { snapshot, commands, undo };
}

const chColor = (ch: number) => `var(--ch-${ch})`;

export default function ControlSheet() {
  const { snapshot, commands, undo } = useLocalProject();
  const [selected, setSelected] = useState("p1");
  const [muted, setMuted] = useState<Set<number>>(new Set([1]));
  const [solo, setSolo] = useState<number | null>(null);
  const [tool, setTool] = useState<"draw" | "select">("draw");
  const [playing, setPlaying] = useState(false);
  const [loop, setLoop] = useState(true);
  const [armed, setArmed] = useState(false);
  const [following, setFollowing] = useState(false);
  const [bpmPreview, setBpmPreview] = useState<number | null>(null);
  const [current, setCurrent] = useState(0);

  const live = snapshot.patterns.filter((p) => p.deleted === null);
  const pattern = live.find((p) => p.id === selected) ?? live[0];
  const stepsFor = (ch: number) =>
    Array.from({ length: pattern?.lengthSteps ?? 16 }, (_, i) =>
      (pattern?.notes ?? []).some((n) => n.note.ch === ch && n.note.tick === i * STEP_TICKS),
    );

  useEffect(() => {
    if (!playing) return;
    const bpm = snapshot.bpm;
    const id = setInterval(() => setCurrent((c) => (c + 1) % (pattern?.lengthSteps ?? 16)), 60000 / bpm / 4);
    return () => clearInterval(id);
  }, [playing, snapshot.bpm, pattern?.lengthSteps]);

  useEffect(
    () =>
      undo.onChange(({ type, step }) =>
        announce({ text: `${type === "undo" ? "Undid" : "Redid"}: ${step.label}` }),
      ),
    [undo],
  );

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "z") return;
      e.preventDefault();
      if (e.shiftKey) undo.redo();
      else undo.undo();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [undo]);

  return (
    <div className="sheet">
      <header className="sheet-head">
        <h1>Control sheet</h1>
        <p>Development only. Every control in every state. Edits go through the shared commands; Ctrl+Z undoes.</p>
      </header>

      <Section title="Type in use">
        <div className="sheet-specimen">
          <div className="sheet-specimen-row">
            {BUILTIN_CHANNELS.map((c) => (
              <span key={c.index} style={{ font: "var(--fw-strong) var(--fs-name) var(--font-cond)" }}>
                {c.name}
              </span>
            ))}
          </div>
          <span>Pattern 2 · 2 bars · 14 notes</span>
          <span className="num" style={{ fontSize: "var(--fs-readout)", fontWeight: 600, color: "var(--text-strong)" }}>
            128.00 BPM · 03.2.480 · 0123456789
          </span>
          <span>Ada deleted Pattern 3 — Restore</span>
          <span style={{ color: "var(--text-dim)", fontSize: "var(--fs-meta)" }}>
            click to toggle · drag to paint · right-click to clear · Alt: no snap · Ctrl: select
          </span>
          <span>Offline — changes will sync · Server limit reached — try again after 00:00 UTC</span>
        </div>
      </Section>

      <Section title="Tokens">
        <SwatchRow label="Neutral ramp" names={Array.from({ length: 12 }, (_, i) => `n${i + 1}`)} />
        <SwatchRow label="Steps" names={["step-off", "step-off-alt"]} />
        <SwatchRow label="Channels (fill)" names={Array.from({ length: 12 }, (_, i) => `ch-${i}`)} />
        <SwatchRow
          label="Presence (stroke)"
          names={[...PRESENCE_COLORS]}
          stroke
        />
        <SwatchRow label="Signals" names={["signal-now", "signal-record", "signal-warn"]} captions={["Your playhead", "Record", "Warning"]} />
      </Section>

      <Section title="Type">
        <div className="sheet-type">
          <span style={{ font: "var(--fw-strong) var(--fs-title) var(--font-sans)" }}>Panel title 16 / 600</span>
          <span style={{ font: "var(--fw-strong) var(--fs-name) var(--font-cond)" }}>Channel name 13 / 600 condensed</span>
          <span>Label 12 / 500</span>
          <span style={{ fontSize: "var(--fs-meta)", color: "var(--text-dim)" }}>Meta 11 / 500, dim</span>
          <span className="num" style={{ fontSize: "var(--fs-readout)", fontWeight: 600, color: "var(--text-strong)" }}>
            128.00 · 03.2.480
          </span>
        </div>
      </Section>

      <Section title="Transport and readouts">
        <div className="sheet-row">
          <TransportButton label="Return to start" glyph={<ToStartGlyph />} onClick={() => setCurrent(0)} />
          <TransportButton label="Stop" glyph={<StopGlyph />} onClick={() => { setPlaying(false); setCurrent(0); }} />
          <TransportButton
            label={playing ? "Pause" : "Play"}
            shortcut="Space"
            glyph={playing ? <PauseGlyph /> : <PlayGlyph />}
            active={playing}
            onClick={() => setPlaying((p) => !p)}
          />
          <TransportButton label="Record" glyph={<RecordGlyph />} record active={armed} onClick={() => setArmed((a) => !a)} />
          <TransportButton label="Loop" glyph={<LoopGlyph />} active={loop} onClick={() => setLoop((l) => !l)} />
          <PositionReadout tick={current * STEP_TICKS} ppq={PPQ} />
          <NumericField
            label="Tempo"
            value={snapshot.bpm}
            min={40}
            max={240}
            step={1}
            fineStep={0.01}
            defaultValue={BPM_DEFAULT}
            unit="BPM"
            format={(v) => v.toFixed(2)}
            onPreview={setBpmPreview}
            onCommit={(v) => {
              setBpmPreview(null);
              commands.setBpm(v);
            }}
          />
          <span className="sheet-note">
            {bpmPreview !== null ? `Preview ${bpmPreview.toFixed(2)} (not shared until release)` : "Shared on release"}
          </span>
        </div>
      </Section>

      <Section title="Tools">
        <div className="sheet-row">
          <ToolButton label="Draw" shortcut="P" glyph={<DrawGlyph />} active={tool === "draw"} onClick={() => setTool("draw")} />
          <ToolButton label="Select" shortcut="E" glyph={<SelectGlyph />} active={tool === "select"} onClick={() => setTool("select")} />
          <ToolButton label="Disabled" onClick={() => undefined} disabled />
          <ToolButton label="Undo" shortcut="Ctrl+Z" onClick={() => undo.undo()} disabled={undo.undoDepth === 0} />
          <ToolButton label="Redo" shortcut="Ctrl+Shift+Z" onClick={() => undo.redo()} disabled={undo.redoDepth === 0} />
        </div>
      </Section>

      <Section title={`Sequencer rows · ${pattern?.name ?? ""}`}>
        <div className="sheet-rack">
          {BUILTIN_CHANNELS.map((c) => (
            <div className="sheet-rackrow" key={c.index}>
              <MuteLight
                name={c.name}
                color={chColor(c.index)}
                muted={muted.has(c.index)}
                soloed={solo === c.index}
                silencedBySolo={solo !== null && solo !== c.index}
                onToggleMute={() =>
                  setMuted((m) => {
                    const next = new Set(m);
                    if (next.has(c.index)) next.delete(c.index);
                    else next.add(c.index);
                    return next;
                  })
                }
                onToggleSolo={() => setSolo((s) => (s === c.index ? null : c.index))}
              />
              <span className="sheet-chnum num">{c.index + 1}</span>
              <span className="sheet-chname">{c.name}</span>
              <StepRow
                name={c.name}
                color={chColor(c.index)}
                steps={stepsFor(c.index)}
                current={playing ? current : null}
                onCommit={(changes) => pattern && commands.setSteps(pattern.id, c.index as ChannelIndex, changes)}
              />
            </div>
          ))}
        </div>
        <div className="sheet-states">
          {(
            [
              ["Off", {}],
              ["Off, 2nd group", { "data-alt": true }],
              ["Hover", { "data-force": "hover" }],
              ["On", { "data-on": true }],
              ["On, hover", { "data-on": true, "data-force": "hover" }],
              ["Your playhead", { "data-current": true }],
              ["Lit + playhead", { "data-on": true, "data-current": true }],
              ["Focus", { "data-force": "focus" }],
              ["Disabled", { disabled: true }],
            ] as const
          ).map(([label, attrs]) => (
            <figure key={label}>
              <button className="step" style={{ "--ch": chColor(0) } as CSSProperties} aria-label={label} {...attrs} />
              <figcaption>{label}</figcaption>
            </figure>
          ))}
        </div>
      </Section>

      <Section title="Mute lights">
        <div className="sheet-states">
          {(
            [
              ["On", { muted: false, soloed: false, silencedBySolo: false }],
              ["Muted", { muted: true, soloed: false, silencedBySolo: false }],
              ["Soloed", { muted: false, soloed: true, silencedBySolo: false }],
              ["Silent (solo elsewhere)", { muted: false, soloed: false, silencedBySolo: true }],
            ] as const
          ).map(([label, state]) => (
            <figure key={label}>
              <MuteLight name="Kick" color={chColor(0)} {...state} onToggleMute={() => undefined} onToggleSolo={() => undefined} />
              <figcaption>{label}</figcaption>
            </figure>
          ))}
        </div>
      </Section>

      <Section title="Pattern list">
        <div className="sheet-patterns">
          {live.map((p, i) => (
            <PatternItem
              key={p.id}
              pattern={p}
              index={i}
              selected={p.id === pattern?.id}
              partnerColor={i === 1 ? "var(--pr-cyan)" : null}
              partnerName={i === 1 ? "Ada" : null}
              onSelect={() => setSelected(p.id)}
              onRename={(name) => commands.renamePattern(p.id, name)}
              onDuplicate={() => commands.duplicatePattern(p.id)}
              onDelete={() => commands.deletePattern(p.id)}
              onSplit={() => commands.splitPatternByChannel(p.id)}
              onColor={(color) => commands.setPatternColor(p.id, color)}
              colorOf={(ch) => ch}
            />
          ))}
          <button className="toolbtn" onClick={() => {
              const id = commands.createPattern();
              if (id) setSelected(id);
            }}>
            New pattern
          </button>
          <div className="sheet-note">
            In the bin: {snapshot.patterns.filter((p) => p.deleted !== null).map((p) => p.name).join(", ") || "none"}
          </div>
        </div>
      </Section>

      <Section title="Presence">
        <div className="sheet-row">
          <PresenceChip name="Ada" color="var(--pr-cyan)" state="live" following={following} onFollow={() => setFollowing((f) => !f)} />
          <PresenceChip name="Sam Okafor" color="var(--pr-magenta)" state="reconnecting" onFollow={() => undefined} />
          <PresenceChip name="Lee" color="var(--pr-yellow)" state="away" onFollow={() => undefined} />
        </div>
      </Section>

      <Section title="Connection states">
        <div className="sheet-column">
          {(["synced", "local", "offline", "reconnecting", "quota"] as ConnectionState[]).map((s) => (
            <ConnectionStatus key={s} state={s} syncCode={s === "synced" ? "7f3a9c" : undefined} />
          ))}
        </div>
      </Section>

      <div className="sheet-hintbar">
        <HintBar>
          <ConnectionStatus state="local" />
        </HintBar>
      </div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="sheet-section">
      <h2>{title}</h2>
      {children}
    </section>
  );
}

function SwatchRow({ label, names, captions, stroke }: { label: string; names: string[]; captions?: string[]; stroke?: boolean }) {
  return (
    <div className="sheet-swatches">
      <span className="sheet-swatchlabel">{label}</span>
      {names.map((n, i) => (
        <figure key={n}>
          <span
            className="sheet-swatch"
            data-stroke={stroke || undefined}
            style={{ "--sw": `var(--${n})` } as CSSProperties}
          />
          <figcaption>{captions?.[i] ?? n}</figcaption>
        </figure>
      ))}
    </div>
  );
}
