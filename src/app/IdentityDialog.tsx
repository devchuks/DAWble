import { useState, type CSSProperties } from "react";
import { PRESENCE_COLORS, colorName, type PresenceColor } from "../../shared/presence";
import { USER_NAME_MAX } from "../../shared/schema";
import { loadIdentity, saveIdentity, type Identity } from "../collab/identity";
import "./home.css";

/** Asked once per browser (and whenever you click your own name): name and presence colour. */
export function IdentityDialog({
  onDone,
  onCancel,
  taken,
}: {
  onDone: (identity: Identity) => void;
  onCancel?: () => void;
  /** Colours partners in this project are using, with their names. */
  taken?: ReadonlyMap<PresenceColor, string>;
}) {
  const existing = loadIdentity();
  const [name, setName] = useState(existing?.name ?? "");
  const [color, setColor] = useState<PresenceColor>(
    existing?.color ?? PRESENCE_COLORS.find((c) => !taken?.has(c)) ?? "pr-cyan",
  );
  const valid = name.trim().length > 0;
  const submit = () => valid && onDone(saveIdentity(name, color));
  return (
    <div className="dialog-backdrop">
      <form
        className="dialog"
        role="dialog"
        aria-label="Your name and colour"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <h1>Your name and colour</h1>
        <p className="dialog-note">Your partner sees these. They're remembered on this browser.</p>
        <label className="dialog-field">
          <span>Name</span>
          <input
            autoFocus
            maxLength={USER_NAME_MAX}
            value={name}
            onChange={(e) => setName(e.target.value)}
            aria-label="Name"
          />
        </label>
        <fieldset className="dialog-colors">
          <legend>Colour</legend>
          {PRESENCE_COLORS.map((c) => {
            const by = taken?.get(c);
            return (
              <button
                type="button"
                key={c}
                className="dialog-swatch"
                aria-label={by ? `${colorName(c)}, used by ${by}` : colorName(c)}
                aria-pressed={c === color}
                disabled={Boolean(by)}
                title={by ? `Used by ${by}` : undefined}
                style={{ "--person": `var(--${c})` } as CSSProperties}
                onClick={() => setColor(c)}
              >
                <i aria-hidden="true" />
                <span>{by ? by : colorName(c)}</span>
              </button>
            );
          })}
        </fieldset>
        <div className="dialog-actions">
          {onCancel && (
            <button type="button" className="toolbtn" onClick={onCancel}>
              Cancel
            </button>
          )}
          <button type="submit" className="toolbtn dialog-primary" disabled={!valid}>
            Continue
          </button>
        </div>
      </form>
    </div>
  );
}
