import { createPortal } from "react-dom";
import { useLayoutEffect, useRef, useState } from "react";
import { BPM_MAX, BPM_MIN } from "../../../shared/schema";
import { CloseGlyph, StretchGlyph } from "../../ui/icons";

interface Props {
  name: string;
  initialBpm: number;
  estimated: boolean;
  projectBpm: number;
  onFit: (bpm: number) => void;
  onClose: () => void;
}

export function ClipTempoDialog(props: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [text, setText] = useState(String(props.initialBpm));
  const bpm = Number(text);
  const valid = bpm >= BPM_MIN && bpm <= BPM_MAX;
  useLayoutEffect(() => {
    dialog.current?.showModal();
  }, []);
  return createPortal(
    <dialog
      ref={dialog}
      className="studio-modal"
      aria-label="Fit to tempo"
      onCancel={props.onClose}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <form className="dialog" onSubmit={(e) => {
        e.preventDefault();
        if (valid) props.onFit(bpm);
      }}>
        <h1>Fit to tempo</h1>
        <p className="dialog-note">{props.name} · Project {props.projectBpm} BPM</p>
        <label className="dialog-field">
          {props.estimated ? "Source BPM (estimated)" : "Source BPM"}
          <input
            aria-label="Source BPM"
            type="number"
            min={BPM_MIN}
            max={BPM_MAX}
            step="0.01"
            autoFocus
            value={text}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => setText(e.currentTarget.value)}
          />
        </label>
        <div className="dialog-actions">
          <button type="button" className="toolbtn" onClick={props.onClose}><CloseGlyph /> Cancel</button>
          <button type="submit" className="toolbtn" disabled={!valid}><StretchGlyph /> Fit</button>
        </div>
      </form>
    </dialog>,
    document.body,
  );
}
