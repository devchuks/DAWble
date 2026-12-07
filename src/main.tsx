import { StrictMode, lazy, Suspense, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource/saira/400.css";
import "@fontsource/saira/500.css";
import "@fontsource/saira/600.css";
import "@fontsource/saira-semi-condensed/500.css";
import "@fontsource/saira-semi-condensed/600.css";
import "@fontsource/sometype-mono/500.css";
import "@fontsource/sometype-mono/600.css";
// The other themes' fonts (Theme menu). Browsers fetch a font's files only when a theme uses it.
import "@fontsource/barlow-semi-condensed/400.css";
import "@fontsource/barlow-semi-condensed/500.css";
import "@fontsource/barlow-semi-condensed/600.css";
import "@fontsource/jetbrains-mono/500.css";
import "@fontsource/jetbrains-mono/600.css";
import "@fontsource/chakra-petch/400.css";
import "@fontsource/chakra-petch/500.css";
import "@fontsource/chakra-petch/600.css";
import "@fontsource/ibm-plex-mono/500.css";
import "@fontsource/ibm-plex-mono/600.css";
import "@fontsource/sora/400.css";
import "@fontsource/sora/500.css";
import "@fontsource/sora/600.css";
// DM Mono stops at 500; its 600 text uses 500.
import "@fontsource/dm-mono/500.css";
import "./ui/tokens.css";
import "./ui/base.css";
import "./ui/controls.css";
import { App } from "./App";
import { ErrorBoundary, watchErrors } from "./app/Recovery";
import { applyTheme, applyUiSize } from "./ui/theme";
import { hasDataToMove, moveConfig, MOVED_KEY, newAddress } from "./app/move";
import { MoveFromOld, MoveReceiver } from "./app/MovePage";
applyTheme();
applyUiSize();
watchErrors();

// The control sheet exists only in development builds.
const ControlSheet = import.meta.env.DEV ? lazy(() => import("./dev/ControlSheet")) : null;
const showSheet = ControlSheet !== null && location.pathname.startsWith("/dev/ui");

const root = createRoot(document.getElementById("root")!);
const render = (page: ReactNode) => root.render(<StrictMode>{page}</StrictMode>);

/**
 * The move to dawble.studio (src/app/move.ts). On the old address: redirect, or offer to move this
 * browser's data first. On the new address opened by that offer: receive it. Otherwise DAWble.
 */
async function start() {
  const move = moveConfig();
  if (move && location.origin === move.oldOrigin) {
    const moved = (() => {
      try {
        return localStorage.getItem(MOVED_KEY) === "1";
      } catch {
        return true; // no storage here: nothing saved to move either
      }
    })();
    if (moved || !(await hasDataToMove())) {
      location.replace(newAddress(move));
      return;
    }
    render(<MoveFromOld config={move} />);
    return;
  }
  if (move && location.origin === move.newOrigin && new URLSearchParams(location.search).get("move") === "1") {
    render(<MoveReceiver config={move} />);
    return;
  }
  render(
    showSheet && ControlSheet ? (
      <Suspense fallback={null}>
        <ControlSheet />
      </Suspense>
    ) : (
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
    ),
  );
}
void start();
