/**
 * When something goes wrong (cross-check findings 37 and 43):
 * - a render error anywhere no longer blanks the page with the audio still playing: the error
 *   boundary stops the engine and offers Reload and, while a project is open, Download backup;
 * - errors outside rendering (a failed promise, a thrown event handler) are reported once in the
 *   hint bar instead of disappearing;
 * - the open studio registers how to save a backup, so the boundary can offer it even after the
 *   studio itself has failed.
 */
import { Component, type ErrorInfo, type ReactNode } from "react";
import { engine } from "../audio/engine";
import { announce } from "../ui/hint";

let backupHandler: (() => Promise<void>) | null = null;
/** The open studio's "Save backup"; null when no project is open. */
export function setBackupHandler(handler: (() => Promise<void>) | null) {
  backupHandler = handler;
}

/** Errors outside rendering, said once each (the same message isn't repeated). */
let said = "";
const report = (message: string) => {
  if (message === said) return;
  said = message;
  announce({ text: `Something failed: ${message}. If the studio stops responding, reload the page.` });
};
export function watchErrors() {
  window.addEventListener("error", (e) => report(e.message || "an error"));
  window.addEventListener("unhandledrejection", (e) => {
    const r: unknown = e.reason;
    report(r instanceof Error ? r.message : String(r));
  });
}

interface State {
  error: Error | null;
  /** The studio's backup, taken when the error happened (closing the studio unregisters it). */
  backup: (() => Promise<void>) | null;
}

export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  override state: State = { error: null, backup: null };

  static getDerivedStateFromError(error: Error): State {
    return { error, backup: backupHandler };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    // Nothing keeps playing behind a broken screen.
    try {
      engine.stop();
    } catch {
      /* the engine may be what failed */
    }
    console.error(error, info.componentStack);
  }

  override render() {
    const { error, backup } = this.state;
    if (!error) return this.props.children;
    return (
      <main className="recovery" role="alert">
        <h1>The studio stopped because of an error</h1>
        <p>Playback is stopped. Reload opens the project again; Download backup saves it as a file first.</p>
        <p className="recovery-detail">{error.message}</p>
        <div className="recovery-actions">
          <button className="toolbtn" onClick={() => location.reload()}>
            Reload
          </button>
          {backup && (
            <button className="toolbtn" onClick={() => void backup()}>
              Download backup
            </button>
          )}
        </div>
      </main>
    );
  }
}
