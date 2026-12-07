// Two-browser check of the live site (`npm run check:live`, or `node scripts/live-check.mjs <url>`):
// create a shared project, join it twice by its invite link, and see each person's step on the
// other's screen, then reload. Uses the installed Chrome (channel "chrome"; no Playwright browser
// download). Prints "SMOKE OK" or "SMOKE FAILED: ..." and exits 1 on failure.
// Each run leaves one small project on the live server (rooms are not deleted).
import { chromium } from "@playwright/test";

const U = process.argv[2] ?? "https://dawble.studio"; // since 6 Dec 2026; dawble.pages.dev redirects there
const t0 = Date.now();
const log = (m) => console.log(`${((Date.now() - t0) / 1000).toFixed(1)}s ${m}`);
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const maker = await browser.newContext();
  const mp = await maker.newPage();
  await mp.goto(U);
  await mp.getByRole("button", { name: "New project", exact: true }).click();
  await mp.waitForURL(/\/p\/[A-Za-z0-9_-]{12}$/, { timeout: 20000 });
  const link = await mp.evaluate(() => {
    const room = location.pathname.split("/")[2];
    return `${location.origin}/p/${room}#k=${localStorage.getItem(`dawble:secret:${room}`)}`;
  });
  await maker.close();
  log("project created");

  const join = async (name) => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto(link);
    await page.getByRole("textbox", { name: "Name" }).fill(name);
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("button", { name: "Kick step 1", exact: true }).waitFor({ timeout: 20000 });
    await page.locator(".connstatus").filter({ hasText: "Synced" }).waitFor({ timeout: 20000 });
    log(`${name} synced`);
    return page;
  };
  const a = await join("Tester A");
  const b = await join("Tester B");
  const step = (p, ch, n) => p.getByRole("button", { name: `${ch} step ${n}`, exact: true });
  const on = (p, ch, n) => step(p, ch, n).getAttribute("data-on");

  let t = Date.now();
  await step(a, "Kick", 1).click();
  while ((await on(b, "Kick", 1)) !== "true") {
    if (Date.now() - t > 5000) throw new Error("A's step never reached B");
    await b.waitForTimeout(25);
  }
  log(`A's step reached B in ${Date.now() - t} ms`);
  t = Date.now();
  await step(b, "Clap", 5).click();
  while ((await on(a, "Clap", 5)) !== "true") {
    if (Date.now() - t > 5000) throw new Error("B's step never reached A");
    await a.waitForTimeout(25);
  }
  log(`B's step reached A in ${Date.now() - t} ms`);
  // Each sees the other in the top bar.
  const chips = async (p) => (await p.locator(".presencechip-name").allInnerTexts()).join(",");
  log(`A sees: ${await chips(a)} · B sees: ${await chips(b)}`);
  // A reload keeps the project (saved on the server).
  await a.reload();
  await a.getByRole("button", { name: "Kick step 1", exact: true }).waitFor({ timeout: 20000 });
  log(`after reload A still has Kick 1: ${await on(a, "Kick", 1)}, Clap 5: ${await on(a, "Clap", 5)}`);
  console.log("SMOKE OK");
} catch (e) {
  console.log("SMOKE FAILED:", e.message);
  process.exitCode = 1;
} finally {
  await browser.close().catch(() => undefined);
  process.exit();
}
