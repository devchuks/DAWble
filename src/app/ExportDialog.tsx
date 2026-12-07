/**
 * Export settings (cross-check finding 24): the WAV format (16-bit with dither, 24-bit or 32-bit
 * float), the sample rate (44.1 or 48 kHz), and, when a loop is set on the ruler, whether to
 * export just the loop. Remembered per browser.
 */
import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { WAV_FORMATS, type WavFormat } from "../audio/wav";
import { CloseGlyph, ExportGlyph } from "../ui/icons";

export interface ExportSettings {
  readonly format: WavFormat;
  readonly rate: 44100 | 48000;
  /** Only the loop selected on the ruler (when there is one). */
  readonly loopOnly: boolean;
}

const KEY = "dawble:export";
const DEFAULTS: ExportSettings = { format: "16", rate: 44100, loopOnly: true };

export function readExportSettings(): ExportSettings {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<ExportSettings> | null;
    return {
      format: WAV_FORMATS.some((f) => f.id === v?.format) ? v!.format! : DEFAULTS.format,
      rate: v?.rate === 48000 ? 48000 : 44100,
      loopOnly: v?.loopOnly !== false,
    };
  } catch {
    return DEFAULTS;
  }
}

export function ExportDialog({ what, hasLoop, onCancel, onExport }: {
  /** "WAV" or "stems". */
  what: "WAV" | "stems";
  hasLoop: boolean;
  onCancel: () => void;
  onExport: (settings: ExportSettings) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [s, setS] = useState(readExportSettings);
  useLayoutEffect(() => {
    ref.current?.showModal();
  }, []);
  const go = () => {
    try {
      localStorage.setItem(KEY, JSON.stringify(s));
    } catch {
      // Storage unavailable: used for this export only.
    }
    onExport(s);
  };
  return createPortal(
    <dialog ref={ref} className="studio-modal" aria-label={`Export ${what}`} onCancel={onCancel} onKeyDown={(e) => e.stopPropagation()}>
      <div className="dialog export-dialog">
        <h1>Export {what}</h1>
        <label className="export-field">
          <span>Format</span>
          <select value={s.format} onChange={(e) => setS({ ...s, format: e.target.value as WavFormat })} aria-label="Format">
            {WAV_FORMATS.map((f) => (
              <option key={f.id} value={f.id}>
                WAV {f.name}
              </option>
            ))}
          </select>
        </label>
        <label className="export-field">
          <span>Sample rate</span>
          <select value={s.rate} onChange={(e) => setS({ ...s, rate: Number(e.target.value) === 48000 ? 48000 : 44100 })} aria-label="Sample rate">
            <option value={44100}>44.1 kHz</option>
            <option value={48000}>48 kHz</option>
          </select>
        </label>
        {hasLoop && (
          <label className="export-check">
            <input type="checkbox" checked={s.loopOnly} onChange={(e) => setS({ ...s, loopOnly: e.target.checked })} />
            <span>Only the loop selected on the ruler</span>
          </label>
        )}
        <div className="dialog-actions">
          <button className="toolbtn" onClick={onCancel}>
            <CloseGlyph /> Cancel
          </button>
          <button className="toolbtn" autoFocus onClick={go}>
            <ExportGlyph /> Export
          </button>
        </div>
      </div>
    </dialog>,
    document.body,
  );
}
