/**
 * The two screens of the move to dawble.studio (see move.ts): the old address's one button, and
 * the new address's receiving page (opened by that button, closed when done).
 */
import { useEffect, useState } from "react";
import { ExportGlyph } from "../ui/icons";
import { folderCount, newAddress, receiveMove, sendMove, type MoveConfig } from "./move";
import "./move.css";

export function MoveFromOld({ config }: { config: MoveConfig }) {
  const [state, setState] = useState<"idle" | "moving" | "done" | "failed">("idle");
  const [error, setError] = useState("");
  const [folders, setFolders] = useState(0);
  useEffect(() => {
    void folderCount().then(setFolders);
  }, []);
  const target = new URL(config.newOrigin).host;
  const move = () => {
    setState("moving");
    sendMove(config).then(
      () => {
        setState("done");
        location.replace(newAddress(config));
      },
      (e: unknown) => {
        setError(e instanceof Error ? e.message : String(e));
        setState("failed");
      },
    );
  };
  return (
    <main className="move" aria-label="DAWble has moved">
      <section className="move-card">
        <h1>DAWble has moved to {target}</h1>
        <p>
          This browser has DAWble projects, sounds or invite keys saved at this address. Move them to {target} to keep using them
          there. They also stay here.
        </p>
        {folders > 0 && <p>Sound folders you added stay behind: add them again in the sound browser at {target}.</p>}
        {state === "failed" && (
          <p className="move-error" role="alert">
            The move didn't finish: {error}
          </p>
        )}
        {state === "moving" && <p role="status">Moving. Keep both tabs open.</p>}
        {state === "done" && <p role="status">Moved. Opening {target}.</p>}
        <div className="move-actions">
          <button className="toolbtn dialog-primary" disabled={state === "moving" || state === "done"} onClick={move}>
            <ExportGlyph /> Move my projects to {target}
          </button>
          <a className="move-skip" href={newAddress(config)}>
            Go to {target} without moving
          </a>
        </div>
      </section>
    </main>
  );
}

export function MoveReceiver({ config }: { config: MoveConfig }) {
  const [state, setState] = useState<"waiting" | "moving" | "done" | "failed">("waiting");
  const [detail, setDetail] = useState("");
  useEffect(
    () =>
      receiveMove(config, (s, d) => {
        setState(s);
        if (d) setDetail(d);
        // Done: this tab closes; the old tab opens DAWble here.
        if (s === "done") window.setTimeout(() => window.close(), 300);
      }),
    [config],
  );
  return (
    <main className="move" aria-label="Moving DAWble">
      <section className="move-card">
        <h1>{state === "done" ? "Moved" : state === "failed" ? "The move didn't finish" : "Moving your DAWble data"}</h1>
        {state === "failed" ? (
          <p className="move-error" role="alert">
            {detail} <a href="/">Open DAWble</a>
          </p>
        ) : (
          <p role="status">{state === "done" ? "This tab closes now." : "Keep this tab open until it closes."}</p>
        )}
      </section>
    </main>
  );
}
