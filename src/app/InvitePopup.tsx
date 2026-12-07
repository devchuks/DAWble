import { useEffect, useRef, useState } from "react";
import { ExportGlyph, RestoreGlyph } from "../ui/icons";

/**
 * Shown after clicking Invite: says whether the link was copied, shows the link so it can be
 * copied by hand, and says who can use it.
 */
export function InvitePopup({
  link,
  copied,
  onCopy,
  onClose,
  onNewLink,
}: {
  link: string;
  copied: boolean;
  onCopy: () => void;
  onClose: () => void;
  /** Makes a new link (the old one stops working); absent where it can't be done. */
  onNewLink?: () => Promise<void>;
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    field.current?.select();
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose, link]);

  return (
    <div className="dialog-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog invite" role="dialog" aria-label="Invite link">
        <h1>{copied ? "Invite link copied" : "Copy this invite link"}</h1>
        <input
          ref={field}
          className="invite-link"
          readOnly
          value={link}
          aria-label="Invite link"
          onFocus={(e) => e.currentTarget.select()}
        />
        <p className="dialog-note">
          Send it to the producer you're working with. Anyone with this link can open and edit this
          project, so share it only with them.
        </p>
        {confirming && (
          <p className="dialog-note" role="alert">
            The current link will stop working, and everyone using it is disconnected until you send them the new one.
          </p>
        )}
        <div className="dialog-actions">
          {onNewLink && (
            <button
              className="toolbtn"
              disabled={busy}
              onClick={async () => {
                if (!confirming) {
                  setConfirming(true);
                  return;
                }
                setBusy(true);
                try {
                  await onNewLink();
                } finally {
                  setBusy(false);
                  setConfirming(false);
                }
              }}
            >
              <RestoreGlyph /> {confirming ? "Make the new link" : "New link"}
            </button>
          )}
          <button className="toolbtn" onClick={onCopy}>
            <ExportGlyph /> Copy again
          </button>
          <button className="toolbtn dialog-primary" onClick={onClose} autoFocus>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
