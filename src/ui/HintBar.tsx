import { useEffect, useState, type ReactNode } from "react";
import { onAnnounce, type HintEvent } from "./hint";

interface Hover {
  text: string;
  keys: string | null;
}

/** How long an event ("Undid: Add 3 steps") takes priority over the hovered control. */
const EVENT_MS = 6000;

/** Bottom status line: hovered control or latest event on the left, status on the right. */
export function HintBar({ children }: { children?: ReactNode }) {
  const [hover, setHover] = useState<Hover | null>(null);
  const [event, setEvent] = useState<HintEvent | null>(null);

  useEffect(() => {
    let current: HTMLElement | null = null;
    // The hovered control can change its own hint (a step toggled by undo), so watch it.
    const watcher = new MutationObserver(() => current && setHover(describe(current)));
    const read = (target: EventTarget | null) => {
      const el = target instanceof Element ? target.closest<HTMLElement>("[data-hint]") : null;
      if (el === current) return;
      current = el;
      watcher.disconnect();
      if (el) watcher.observe(el, { attributes: true, attributeFilter: ["data-hint", "data-hint-keys"] });
      setHover(el ? describe(el) : null);
    };
    const over = (e: Event) => read(e.target);
    document.addEventListener("pointerover", over);
    document.addEventListener("focusin", over);
    return () => {
      watcher.disconnect();
      document.removeEventListener("pointerover", over);
      document.removeEventListener("focusin", over);
    };
  }, []);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = onAnnounce((e) => {
      setEvent(e);
      clearTimeout(timer);
      if (e) timer = setTimeout(() => setEvent(null), EVENT_MS);
    });
    return () => {
      off();
      clearTimeout(timer);
    };
  }, []);

  return (
    <footer className="hintbar">
      <div className="hintbar-hint" role="status" aria-live="polite" data-event={event ? true : undefined}>
        {event ? (
          <>
            <span>{event.text}</span>
            {event.action && (
              <button className="hintbar-action" onClick={event.action.run}>
                {event.action.label}
              </button>
            )}
          </>
        ) : hover ? (
          <>
            <span>{hover.text}</span>
            {hover.keys && <span className="hintbar-keys">{hover.keys}</span>}
          </>
        ) : null}
      </div>
      <div className="hintbar-right">{children}</div>
    </footer>
  );
}

function describe(el: HTMLElement): Hover {
  return { text: el.dataset.hint ?? "", keys: el.dataset.hintKeys ?? null };
}
