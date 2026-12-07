/**
 * The theme, chosen per browser (Warm by default). The page's `data-theme` switches the colour
 * tokens, corners and fonts (src/ui/tokens.css); canvases re-read their colours when it changes
 * (useTheme). Each theme is checked by tests/unit/contrast.test.ts.
 */
import { useSyncExternalStore } from "react";

/** In menu order. "dark" is the original warm look (its id is kept so saved choices still work). */
export const THEMES = [
  { id: "dark", name: "Warm" },
  { id: "slate", name: "Slate" },
  { id: "graphite", name: "Graphite" },
  { id: "midnight", name: "Midnight" },
  { id: "light", name: "Light" },
] as const;
export type Theme = (typeof THEMES)[number]["id"];
const isTheme = (v: unknown): v is Theme => THEMES.some((t) => t.id === v);
const KEY = "dawble:theme";
const listeners = new Set<() => void>();

function read(): Theme {
  try {
    const stored = localStorage.getItem(KEY);
    return isTheme(stored) ? stored : "dark";
  } catch {
    return "dark";
  }
}

let current: Theme = read();

/** Sets data-theme on the page. Called once at start-up, then by setTheme. */
export function applyTheme(theme: Theme = current) {
  document.documentElement.dataset.theme = theme;
}

export function setTheme(theme: Theme) {
  current = theme;
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    /* storage unavailable: the choice lasts until the page closes */
  }
  applyTheme(theme);
  listeners.forEach((l) => l());
}

export function useTheme(): Theme {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
  );
}

// ---------- UI size (FL's UI scaling) ----------

/** In menu order: the factor every size token is multiplied by. */
export const UI_SIZES = [
  { id: "small", name: "Small", scale: 0.9 },
  { id: "normal", name: "Normal", scale: 1 },
  { id: "large", name: "Large", scale: 1.15 },
  { id: "huge", name: "Huge", scale: 1.3 },
] as const;
export type UiSize = (typeof UI_SIZES)[number]["id"];
const SIZE_KEY = "dawble:uiSize";
const sizeListeners = new Set<() => void>();

function readSize(): UiSize {
  try {
    const v = localStorage.getItem(SIZE_KEY);
    // Large by default (30 Nov 2026: at Normal the owner found controls "incredibly tiny and hard to use").
    return UI_SIZES.some((s) => s.id === v) ? (v as UiSize) : "large";
  } catch {
    return "large";
  }
}
let currentSize: UiSize = readSize();

/** Sets --ui-scale on the page. Called once at start-up, then by setUiSize. */
export function applyUiSize(size: UiSize = currentSize) {
  document.documentElement.style.setProperty("--ui-scale", String(UI_SIZES.find((s) => s.id === size)!.scale));
}

export function setUiSize(size: UiSize) {
  currentSize = size;
  try {
    localStorage.setItem(SIZE_KEY, size);
  } catch {
    /* storage unavailable: the choice lasts until the page closes */
  }
  applyUiSize(size);
  sizeListeners.forEach((l) => l());
}

export function useUiSize(): UiSize {
  return useSyncExternalStore(
    (l) => {
      sizeListeners.add(l);
      return () => sizeListeners.delete(l);
    },
    () => currentSize,
  );
}

// ---------- Partners' highlights ----------

/**
 * Whether partners' selections, drags, hover and pointers are drawn in the editors (roadmap: a
 * setting to hide them). Their locks still apply and still show, so you can see why a note won't
 * move. Per browser.
 */
const HIGHLIGHTS_KEY = "dawble:partnerHighlights";
const highlightListeners = new Set<() => void>();
let highlights = (() => {
  try {
    return localStorage.getItem(HIGHLIGHTS_KEY) !== "off";
  } catch {
    return true;
  }
})();

export function setPartnerHighlights(on: boolean) {
  highlights = on;
  try {
    localStorage.setItem(HIGHLIGHTS_KEY, on ? "on" : "off");
  } catch {
    // Storage unavailable: for this visit only.
  }
  highlightListeners.forEach((l) => l());
}

export function usePartnerHighlights(): boolean {
  return useSyncExternalStore(
    (l) => {
      highlightListeners.add(l);
      return () => highlightListeners.delete(l);
    },
    () => highlights,
  );
}
