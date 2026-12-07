/**
 * Tooltips for buttons that show only an icon: hover one for a moment and its name appears
 * under it (with its shortcut, if it has one). Any element with `data-tip` gets one; compact
 * tool buttons set it themselves. The hint bar at the bottom still says more (what the mouse and
 * keys do). Touch screens don't hover, so they don't get tooltips.
 */
import { useEffect, useState } from "react";

const DELAY_MS = 450;
/** What gets a tooltip: anything marked, and the app's buttons (only when they show no words). */
const TIPPED = "[data-tip], .toolbtn[aria-label], .transportbtn[aria-label], .mixer-toggle[aria-label], .panel-close";

/** The tooltip's words; empty when the button already shows its name. */
function tipText(el: HTMLElement): string {
  // `data-tip-cut`: only when the element's own text doesn't fit (a long name ending in "…").
  if (el.dataset.tipCut !== undefined && el.scrollWidth <= el.clientWidth) return "";
  if (el.dataset.tip) return el.dataset.tip;
  const label = el.querySelector<HTMLElement>(".toolbtn-label");
  if (label && label.offsetParent !== null) return "";
  if ([...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim())) return "";
  const name = el.getAttribute("aria-label") ?? "";
  const keys = el.getAttribute("aria-keyshortcuts");
  return keys ? `${name} (${keys})` : name;
}

export function Tooltips() {
  const [tip, setTip] = useState<{ text: string; x: number; y: number; above: boolean } | null>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let current: HTMLElement | null = null;
    const hide = () => {
      clearTimeout(timer);
      current = null;
      setTip(null);
    };
    const over = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      const el = (e.target as Element | null)?.closest<HTMLElement>(TIPPED) ?? null;
      if (el === current) return;
      hide();
      if (!el) return;
      current = el;
      timer = setTimeout(() => {
        if (current !== el || !el.isConnected) return;
        const r = el.getBoundingClientRect();
        const above = r.bottom + 32 > window.innerHeight;
        const text = tipText(el);
        if (text) setTip({ text, x: r.left + r.width / 2, y: above ? r.top - 4 : r.bottom + 4, above });
      }, DELAY_MS);
    };
    document.addEventListener("pointerover", over);
    document.addEventListener("pointerdown", hide, true);
    document.addEventListener("scroll", hide, true);
    window.addEventListener("blur", hide);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("pointerover", over);
      document.removeEventListener("pointerdown", hide, true);
      document.removeEventListener("scroll", hide, true);
      window.removeEventListener("blur", hide);
    };
  }, []);
  if (!tip?.text) return null;
  return (
    <div
      className="tooltip"
      role="tooltip"
      data-above={tip.above || undefined}
      style={{ left: Math.max(8, Math.min(window.innerWidth - 8, tip.x)), top: tip.y }}
    >
      {tip.text}
    </div>
  );
}
