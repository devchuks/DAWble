/**
 * The browser for the tests: Chrome started by us, with Playwright connecting to it.
 *
 * Why not let Playwright launch Chrome: on this Windows machine, after a long run Playwright
 * hung while deleting the temporary profile folder it made for Chrome, after every test had
 * passed (logged as "starting temporary directories cleanup", then nothing). Here we make the
 * profile folder, start Chrome on it, connect over Chrome's DevTools connection, and at the end
 * stop Chrome and remove the folder ourselves without waiting on it. Same installed Chrome,
 * same tests; only who owns the browser process changes.
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test as base, chromium, type Browser, type BrowserContextOptions } from "@playwright/test";

const CHROME =
  process.env.CHROME_PATH ??
  (process.platform === "win32"
    ? "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"
    : process.platform === "darwin"
      ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
      : "google-chrome");

/**
 * One fixed profile folder per test worker, reused by every run. Chrome leaves files in it that
 * this machine sometimes refuses to delete afterwards, so a fresh folder per run piled up in
 * Temp (about 250 MB in a day). Reusing the folder keeps it to one per worker. It's outside the
 * project on purpose: the dev server watches the project and would reload pages mid-test.
 * Test contexts are private (nothing they store lands in the profile), so reuse is safe.
 */
async function startChrome(worker: number): Promise<{ browser: Browser; stop: () => void }> {
  const profile = join(tmpdir(), `dawble-test-chrome-worker-${worker}`);
  mkdirSync(profile, { recursive: true });
  const chrome = spawn(
    CHROME,
    [
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--autoplay-policy=no-user-gesture-required",
      // A fake audio output with its own steady clock, so timing tests don't depend on this
      // machine's sound device: with the device unavailable (27 Nov 2026) the audio clock
      // stalled and reported an output latency that grew with it, freezing the playhead.
      "--disable-audio-output",
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  // Chrome prints "DevTools listening on ws://..." to stderr once it's ready.
  const endpoint = await new Promise<string>((resolve, reject) => {
    let text = "";
    const timer = setTimeout(() => reject(new Error("Chrome did not start within 30 s")), 30_000);
    chrome.stderr!.on("data", (chunk: Buffer) => {
      text += chunk.toString();
      const match = text.match(/DevTools listening on (ws:\/\/\S+)/);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]!);
      }
    });
    chrome.on("exit", (code) => reject(new Error(`Chrome exited early (code ${code})`)));
  });
  const browser = await chromium.connectOverCDP(endpoint);
  const stop = () => {
    if (chrome.pid !== undefined && chrome.exitCode === null) {
      if (process.platform === "win32") spawnSync("taskkill", ["/T", "/F", "/PID", String(chrome.pid)], { stdio: "ignore" });
      else chrome.kill("SIGKILL");
    }
  };
  return { browser, stop };
}

/** The same options the config's `use` block gives Playwright's own contexts. */
export const contextDefaults: BrowserContextOptions = {
  baseURL: "http://127.0.0.1:5175",
  viewport: { width: 1440, height: 900 },
};

export const test = base.extend<object, { browser: Browser }>({
  browser: [
    // Playwright reads fixture dependencies from this destructuring, so it must be present.
    // eslint-disable-next-line no-empty-pattern
    async ({}, use, workerInfo) => {
      const { browser, stop } = await startChrome(workerInfo.parallelIndex);
      // Contexts made with browser.newContext() in tests get the config's defaults too.
      const newContext = browser.newContext.bind(browser);
      browser.newContext = async (options?: BrowserContextOptions) => {
        const context = await newContext({ ...contextDefaults, ...options });
        // The tests' click positions are measured at the Normal UI size; new users get Large
        // (src/ui/theme.ts). A test that picks a size itself keeps it.
        await context.addInitScript(() => {
          try {
            if (!localStorage.getItem("dawble:uiSize")) localStorage.setItem("dawble:uiSize", "normal");
            // New device projects with the five built-in channels: the editors' tests measure
            // positions for that layout. The template has a test of its own (studio.spec.ts).
            if (!localStorage.getItem("dawble:test:fiveChannels")) localStorage.setItem("dawble:test:fiveChannels", "1");
          } catch {
            // No storage: the default applies.
          }
        });
        return context;
      };
      await use(browser);
      await browser.close().catch(() => undefined);
      stop();
    },
    { scope: "worker" },
  ],
});

export { expect } from "@playwright/test";
