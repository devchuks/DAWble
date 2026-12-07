/**
 * The project's server backups (cross-check finding 7): the last 20 hourly ones and the last of
 * each of the last 14 days. Restoring one writes it into the project as one edit that partners
 * see arrive; the state just before is backed up first, so a restore can itself be undone by
 * restoring that newest backup.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { RestoreGlyph, CloseGlyph } from "../ui/icons";

export interface BackupEntry {
  readonly at: number;
  readonly bytes: number;
}

type Token = (() => Promise<string>) & { fresh?: () => Promise<string> };

/** The room's backup API, authorised with its session token (a 401 retries once with a new one). */
export function roomBackups(roomId: string, token: Token) {
  const authed = async (path: string, init: RequestInit = {}) => {
    const send = async (t: string) => fetch(`/api/rooms/${encodeURIComponent(roomId)}/${path}`, { ...init, headers: { ...(init.headers ?? {}), Authorization: `Bearer ${t}` } });
    const res = await send(await token());
    return res.status === 401 && token.fresh ? send(await token.fresh()) : res;
  };
  return {
    async list(): Promise<BackupEntry[]> {
      const res = await authed("backups");
      if (!res.ok) throw new Error(`backups: ${res.status}`);
      return ((await res.json()) as { backups: BackupEntry[] }).backups;
    },
    async restore(at: number): Promise<void> {
      const res = await authed("restore", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ at }) });
      if (!res.ok) throw new Error(`restore: ${res.status}`);
    },
  };
}

const when = (at: number) =>
  new Date(at).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const size = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

export function BackupsDialog({ backups, onClose, onRestored }: {
  backups: ReturnType<typeof roomBackups>;
  onClose: () => void;
  onRestored: (at: number) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [list, setList] = useState<BackupEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<BackupEntry | null>(null);
  const [busy, setBusy] = useState(false);
  useLayoutEffect(() => {
    ref.current?.showModal();
  }, []);
  useEffect(() => {
    backups.list().then(setList, () => setError("Couldn't load the backups. Check the connection and open this again"));
  }, [backups]);
  const restore = async (b: BackupEntry) => {
    setBusy(true);
    try {
      await backups.restore(b.at);
      onRestored(b.at);
    } catch {
      setError("Couldn't restore that backup");
      setBusy(false);
      setConfirm(null);
    }
  };
  return createPortal(
    <dialog ref={ref} className="studio-modal" aria-label="Backups" onCancel={onClose} onKeyDown={(e) => e.stopPropagation()}>
      <div className="dialog backups-dialog">
        <h1>Backups</h1>
        {confirm ? (
          <>
            <p className="dialog-note">Restore the backup from {when(confirm.at)}? Everyone in the project gets it.</p>
            <p className="dialog-note">The project as it is now is backed up first: restoring that newest backup undoes this.</p>
            <div className="dialog-actions">
              <button className="toolbtn" autoFocus disabled={busy} onClick={() => setConfirm(null)}>
                <CloseGlyph /> Cancel
              </button>
              <button className="toolbtn" disabled={busy} onClick={() => void restore(confirm)}>
                <RestoreGlyph /> Restore
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="dialog-note">Saved on the server every hour while the project changes; the last of each day is kept for 14 days.</p>
            {error && (
              <p className="dialog-note" role="alert">
                {error}
              </p>
            )}
            {list === null && !error && <p className="dialog-note">Loading…</p>}
            {list && list.length === 0 && <p className="dialog-note">No backups yet</p>}
            {list && list.length > 0 && (
              <ul className="backups-list">
                {list.map((b) => (
                  <li key={b.at}>
                    <span className="num">{when(b.at)}</span>
                    <span className="backups-size num">{size(b.bytes)}</span>
                    <button className="toolbtn" aria-label={`Restore the backup from ${when(b.at)}`} onClick={() => setConfirm(b)}>
                      <RestoreGlyph /> Restore
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div className="dialog-actions">
              <button className="toolbtn" autoFocus onClick={onClose}>
                <CloseGlyph /> Close
              </button>
            </div>
          </>
        )}
      </div>
    </dialog>,
    document.body,
  );
}
