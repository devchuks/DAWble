/**
 * The demo project's guide: a few steps beside the studio, and the button that makes this
 * browser's copy of the demo a shared project (the way to invite people). It can be closed and
 * opened again; whether it is open is remembered in this browser.
 */
import { useState } from "react";
import * as Y from "yjs";
import type { Project } from "../collab/connect";
import { resetDemoProject } from "../collab/connect";
import { createRoom } from "../collab/session";
import { RESTORED_KEY } from "../io/project";
import { CloseGlyph, InviteGlyph } from "../ui/icons";
import "./demo.css";

const OPEN_KEY = "dawble:demo:guide";

export function DemoGuide({ project }: { project: Project }) {
  const [open, setOpen] = useState(() => localStorage.getItem(OPEN_KEY) !== "closed");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const show = (on: boolean) => {
    setOpen(on);
    try {
      localStorage.setItem(OPEN_KEY, on ? "open" : "closed");
    } catch {
      /* storage unavailable: it just opens again next time */
    }
  };

  // A new shared project from this copy, with its samples sent to the server (as for a project file).
  const share = async () => {
    setBusy(true);
    setError(null);
    try {
      const { roomId } = await createRoom(Y.encodeStateAsUpdate(project.doc));
      try {
        sessionStorage.setItem(`${RESTORED_KEY}${roomId}`, JSON.stringify(project.store.get().samples.map((s) => s.id)));
      } catch {
        /* storage unavailable: the samples stay on this device only */
      }
      location.assign(`/p/${roomId}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  const startOver = async () => {
    setBusy(true);
    await resetDemoProject();
    location.reload();
  };

  if (!open)
    return (
      <button className="demo-guide-tab toolbtn" onClick={() => show(true)}>
        Demo guide
      </button>
    );

  return (
    <aside className="demo-guide" aria-label="Demo guide">
      <header>
        <h2>Demo project</h2>
        <button className="toolbtn" data-compact aria-label="Close the guide" onClick={() => show(false)}>
          <CloseGlyph />
        </button>
      </header>
      <p>This is your own copy of the demo. Changes are saved in this browser only.</p>
      <ol>
        <li>
          Press <kbd>Space</kbd> to play the song and again to stop.
        </li>
        <li>Click steps in the Sequencer to change the drums.</li>
        <li>Click a channel's name to open its notes in the Piano Roll.</li>
        <li>Open the Mixer from the buttons at the top to change levels and effects.</li>
      </ol>
      <h3>Work on it with other people</h3>
      <p>
        Make a shared project from this copy. It opens with an Invite button at the top, which copies a private link to send. Everyone with the link can
        edit it at the same time.
      </p>
      <div className="demo-guide-actions">
        <button className="toolbtn demo-guide-primary" disabled={busy} onClick={() => void share()}>
          <InviteGlyph />
          Make a shared project
        </button>
        <button className="toolbtn" disabled={busy} onClick={() => void startOver()}>
          Start over
        </button>
      </div>
      {error && (
        <p className="demo-guide-error" role="alert">
          {error}
        </p>
      )}
    </aside>
  );
}
