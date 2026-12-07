import { defineConfig } from "@playwright/test";

/**
 * Browser tests drive the real screen in the installed Chrome. Each test gets a fresh browser
 * context, so its on-device project starts empty. See docs/07-testing.md (layer 3).
 */
export default defineConfig({
  testDir: "./tests/e2e",
  timeout: 30_000,
  fullyParallel: false,
  // One worker per test file, each with its own Chrome (tests/e2e/fixtures.ts): about 1 minute for everything.
  workers: 2,
  reporter: "list",
  // Starts and stops the dev server itself, whole process tree included (see the file for why
  // Playwright's webServer option isn't used).
  globalSetup: "./tests/e2e/global-setup.ts",
  use: {
    baseURL: "http://127.0.0.1:5175",
    channel: "chrome",
    viewport: { width: 1440, height: 900 },
    launchOptions: { args: ["--autoplay-policy=no-user-gesture-required"] },
    trace: "retain-on-failure",
  },
});
