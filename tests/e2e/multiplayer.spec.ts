/**
 * Two-producer tests (docs/07-testing.md, layer 3). Each producer is a separate browser context
 * (own storage, own identity) connected through the local Worker and room object.
 *
 * Disconnects use routeWebSocket, never context.setOffline: Playwright issue #44056 confirmed
 * that offline emulation leaves open WebSockets connected.
 */
import type { Browser, BrowserContext, Page, WebSocketRoute } from "@playwright/test";
import { expect, test } from "./fixtures";

const SYNC_MS = 2_000;

interface Producer {
  context: BrowserContext;
  page: Page;
  /** Cut this producer's connection to the server; new connections are refused until restore(). */
  cut: () => Promise<void>;
  restore: () => void;
  /** Leaves, as closing the tab would, and closes both ends of every routed socket. */
  close: () => Promise<void>;
}

/** Every producer opened in the current test, closed in afterEach if the test didn't. */
const open = new Set<Producer>();
test.afterEach(async () => {
  await Promise.all([...open].map((p) => p.close()));
});

/** A routed socket: the page's end and the end the test runner opened to the server. */
interface Pair {
  page: WebSocketRoute;
  server: WebSocketRoute;
}

/**
 * Closes both ends. Closing only the page's end left the runner's connection to the server
 * open: the server still counted the producer as present, and the test runner never exited
 * after the last test (found 26 Nov).
 */
const closePair = (p: Pair, code = 1000, reason = "") =>
  Promise.all([
    p.page.close({ code, reason }).catch(() => undefined),
    p.server.close({ code, reason }).catch(() => undefined),
  ]);

/**
 * Opens a producer. `routable` sends their connection through Playwright so the test can cut it
 * (the offline test). Only that test uses it: every routed connection is a second connection
 * that Playwright holds open to the server, and closing many of them made the end of the run
 * wait minutes for close handshakes (found 26 Nov). Everyone else connects directly, as a real
 * browser does.
 */
async function producer(browser: Browser, url: string, name: string, routable = false): Promise<Producer> {
  const context = await browser.newContext();
  let online = true;
  const sockets = new Set<Pair>();
  if (routable) await context.routeWebSocket(/\/parties\//, (ws) => {
    if (!online) {
      void ws.close({ code: 1006, reason: "offline (test)" });
      return;
    }
    const pair = { page: ws, server: ws.connectToServer() };
    sockets.add(pair);
    ws.onClose(() => {
      sockets.delete(pair);
      void pair.server.close().catch(() => undefined);
    });
  });
  const page = await context.newPage();
  await page.goto(url);
  await page.getByRole("textbox", { name: "Name" }).fill(name);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("button", { name: "Kick step 1", exact: true })).toBeVisible();
  await expect(page.locator(".connstatus")).toContainText("Synced", { timeout: 10_000 });
  const self: Producer = {
    context,
    page,
    cut: async () => {
      if (!routable) throw new Error("cut() needs producer(..., routable = true)");
      online = false;
      await Promise.all([...sockets].map((p) => closePair(p, 1006, "offline (test)")));
    },
    restore: () => {
      online = true;
    },
    close: async () => {
      if (!open.delete(self)) return;
      online = false;
      await Promise.all([...sockets].map((p) => closePair(p)));
      sockets.clear();
      await context.close();
    },
  };
  open.add(self);
  return self;
}

/** Creates a project as producer A and returns its invite link. */
async function newProject(browser: Browser): Promise<{ a: Producer; link: string }> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto("/");
  await page.getByRole("button", { name: "New project", exact: true }).click();
  await page.waitForURL(/\/p\/[A-Za-z0-9_-]{12}$/);
  const link = await page.evaluate(() => {
    const room = location.pathname.split("/")[2]!;
    return `${location.origin}/p/${room}#k=${localStorage.getItem(`dawble:secret:${room}`)}`;
  });
  await context.close();
  return { a: await producer(browser, link, "Ada"), link };
}

const hash = (p: Page) => p.evaluate(() => (window as unknown as { __dawble: { contentHash(): Promise<string> } }).__dawble.contentHash());

async function expectInSync(...pages: Page[]) {
  await expect
    .poll(async () => new Set(await Promise.all(pages.map(hash))).size, { timeout: SYNC_MS })
    .toBe(1);
}

const step = (p: Page, channel: string, n: number) => p.getByRole("button", { name: `${channel} step ${n}`, exact: true });

async function notesOf(p: Page) {
  return p.evaluate(() => {
    const d = (window as unknown as { __dawble: { store: { get(): { patterns: { deleted: number | null; notes: { id: string; note: { ch: number; tick: number; pitch: number } }[] }[] } } } }).__dawble;
    return d.store.get().patterns.find((x) => x.deleted === null)!.notes;
  });
}

async function gridPoint(page: Page, tick: number, pitch: number) {
  const scroller = page.locator(".pianoroll-scroller");
  const box = (await scroller.boundingBox())!;
  const { width, scrollTop, scrollLeft } = await scroller.evaluate((el) => ({ width: el.clientWidth, scrollTop: el.scrollTop, scrollLeft: el.scrollLeft }));
  const px = (width - 56 - 8) / 3840;
  return { x: box.x + 56 + tick * px - scrollLeft + 4, y: box.y + 20 + (127 - pitch) * 14 - scrollTop + 7 };
}

test.describe.configure({ mode: "serial" });

test("an edit by one producer appears for the other, and both end identical", async ({ browser }) => {
  const { a, link } = await newProject(browser);
  const b = await producer(browser, link, "Ben");
  await step(a.page, "Kick", 1).click();
  await expect(step(b.page, "Kick", 1)).toHaveAttribute("aria-pressed", "true", { timeout: SYNC_MS });
  await step(b.page, "Clap", 5).click();
  await expect(step(a.page, "Clap", 5)).toHaveAttribute("aria-pressed", "true", { timeout: SYNC_MS });
  await a.page.getByRole("button", { name: "Rename project" }).click();
  const name = a.page.getByRole("textbox", { name: "Project name" });
  await name.fill("Two Producers");
  await name.press("Enter");
  await expect(b.page.getByRole("button", { name: "Rename project" })).toContainText("Two Producers", { timeout: SYNC_MS });
  await expectInSync(a.page, b.page);
  await a.close();
  await b.close();
});

test("each producer sees the other's name, and the pattern they're on", async ({ browser }) => {
  const { a, link } = await newProject(browser);
  const b = await producer(browser, link, "Ben");
  await expect(a.page.locator(".presencechip-name")).toHaveText(["Ben"], { timeout: SYNC_MS });
  await expect(b.page.locator(".presencechip-name")).toHaveText(["Ada"], { timeout: SYNC_MS });
  await expect(b.page.locator(".patternitem-partner")).toHaveCount(1, { timeout: SYNC_MS });
  await b.close();
  // Closing the tab removes them straight away.
  await expect(a.page.locator(".presencechip-name")).toHaveCount(0, { timeout: SYNC_MS });
  await a.close();
});

test("a note your partner is holding is locked until they let go", async ({ browser }) => {
  const { a, link } = await newProject(browser);
  const b = await producer(browser, link, "Ben");
  const at = await gridPoint(a.page, 0, 60);
  await a.page.mouse.click(at.x, at.y);
  await expect.poll(async () => (await notesOf(b.page)).length, { timeout: SYNC_MS }).toBe(1);

  await a.page.mouse.move(at.x, at.y);
  await a.page.mouse.down(); // Ada holds the note
  const bAt = await gridPoint(b.page, 0, 60);
  await expect(b.page.locator(".pianoroll-scroller")).toHaveAttribute("data-hint", /Ada is editing this note/, { timeout: SYNC_MS }).catch(async () => {
    await b.page.mouse.move(bAt.x, bAt.y);
    await expect(b.page.locator(".pianoroll-scroller")).toHaveAttribute("data-hint", /Ada is editing this note/, { timeout: SYNC_MS });
  });
  // Ben tries to drag it away: nothing happens.
  const away = await gridPoint(b.page, 1920, 67);
  await b.page.mouse.move(bAt.x, bAt.y);
  await b.page.mouse.down();
  await b.page.mouse.move(away.x, away.y, { steps: 5 });
  await b.page.mouse.up();
  expect((await notesOf(b.page))[0]!.note).toMatchObject({ tick: 0, pitch: 60 });

  // Ada drags it; when she lets go, both see the new position and the lock is gone.
  const to = await gridPoint(a.page, 960, 64);
  await a.page.mouse.move(to.x, to.y, { steps: 6 });
  await a.page.mouse.up();
  await expect.poll(async () => (await notesOf(b.page))[0]?.note.tick, { timeout: SYNC_MS }).toBe(960);
  await expectInSync(a.page, b.page);
  await a.close();
  await b.close();
});

test("Delete leaves a partner's 500-note hold intact", async ({ browser }) => {
  const { a, link } = await newProject(browser);
  const b = await producer(browser, link, "Ben");
  await a.page.evaluate(() => {
    const studio = (window as unknown as { __dawble: {
      store: { get(): { patterns: { id: string }[] } };
      commands: { addNotes(id: string, notes: { ch: number; tick: number; len: number; pitch: number }[]): void };
    } }).__dawble;
    const notes = Array.from({ length: 500 }, (_, i) => ({
      ch: 4, tick: i === 0 ? 0 : 960 + i * 4, len: i === 0 ? 240 : 12, pitch: 60 + (i % 5),
    }));
    studio.commands.addNotes(studio.store.get().patterns[0]!.id, notes);
  });
  await expect.poll(async () => (await notesOf(b.page)).length, { timeout: SYNC_MS }).toBe(500);
  for (const page of [a.page, b.page]) {
    await page.getByRole("region", { name: "Piano Roll" }).focus();
    await page.keyboard.press("Control+a");
  }
  const at = await gridPoint(a.page, 0, 60);
  await a.page.mouse.move(at.x, at.y);
  await a.page.mouse.down();
  const held = await gridPoint(b.page, 0, 60);
  await expect.poll(async () => {
    await b.page.mouse.move(held.x, held.y);
    return b.page.locator(".pianoroll-scroller").getAttribute("data-hint");
  }, { timeout: SYNC_MS }).toContain("Ada is editing this note");
  await b.page.keyboard.press("Delete");
  expect(await notesOf(b.page)).toHaveLength(500);
  await a.page.mouse.up();
  await a.close();
  await b.close();
});

test("edits made offline merge when the connection comes back", async ({ browser }) => {
  const { a, link } = await newProject(browser);
  const b = await producer(browser, link, "Ben", true);
  await b.cut();
  await expect(b.page.locator(".connstatus")).not.toContainText("Synced", { timeout: 5_000 });
  await step(b.page, "Closed hat", 3).click(); // Ben, offline
  await step(a.page, "Kick", 9).click(); // Ada, online
  await b.page.waitForTimeout(500);
  await expect(step(a.page, "Closed hat", 3)).toHaveAttribute("aria-pressed", "false");
  b.restore();
  await expect(b.page.locator(".connstatus")).toContainText("Synced", { timeout: 10_000 });
  await expect(step(a.page, "Closed hat", 3)).toHaveAttribute("aria-pressed", "true", { timeout: SYNC_MS });
  await expect(step(b.page, "Kick", 9)).toHaveAttribute("aria-pressed", "true", { timeout: SYNC_MS });
  await expectInSync(a.page, b.page);
  await a.close();
  await b.close();
});

test("a late joiner gets everything; the project survives everyone leaving", async ({ browser }) => {
  const { a, link } = await newProject(browser);
  for (const n of [1, 5, 9, 13]) await step(a.page, "Kick", n).click();
  await a.page.getByRole("button", { name: "New", exact: true }).click();
  await a.page.waitForTimeout(300);
  await a.close(); // last one out: the room saves immediately

  const c = await producer(browser, link, "Cal");
  await expect(c.page.locator(".patternitem-name")).toHaveCount(2);
  await c.page.locator(".patternitem-main").first().click();
  for (const n of [1, 5, 9, 13]) await expect(step(c.page, "Kick", n)).toHaveAttribute("aria-pressed", "true");
  await c.close();
});

test("playback is separate: your partner's play button doesn't move your transport", async ({ browser }) => {
  const { a, link } = await newProject(browser);
  const b = await producer(browser, link, "Ben");
  await step(a.page, "Kick", 1).click();
  await a.page.getByRole("button", { name: "Play", exact: true }).click();
  await a.page.waitForTimeout(800);
  await expect(b.page.locator(".readout")).toHaveText("01.1.000");
  await expect(b.page.getByRole("button", { name: "Play", exact: true })).toBeVisible();
  // Ben sees that Ada is playing on her name chip; his screen shows only his own playhead (none).
  await expect(b.page.locator(".presencechip", { hasText: "Ada" })).toContainText("Playing", { timeout: SYNC_MS });
  await expect(b.page.locator(".pianoroll-playhead")).toBeHidden();

  // Ben adds hi-hats while Ada plays: Ada's engine books them within the loop.
  for (const n of [1, 3, 5, 7, 9, 11, 13, 15]) await step(b.page, "Closed hat", n).click();
  await expect
    .poll(
      () => a.page.evaluate(() => (window as unknown as { __dawble: { scheduledEvents: { ch: number }[] } }).__dawble.scheduledEvents.filter((e) => e.ch === 2).length),
      { timeout: 3_000 },
    )
    .toBeGreaterThan(0);
  await a.page.getByRole("button", { name: "Stop" }).click();
  await expect(b.page.locator(".presencechip", { hasText: "Ada" })).toContainText("Live", { timeout: SYNC_MS });
  await a.close();
  await b.close();
});

test("undo only takes back your own edit", async ({ browser }) => {
  const { a, link } = await newProject(browser);
  const b = await producer(browser, link, "Ben");
  await step(a.page, "Kick", 1).click();
  await expect(step(b.page, "Kick", 1)).toHaveAttribute("aria-pressed", "true", { timeout: SYNC_MS });
  await step(b.page, "Clap", 5).click();
  await expect(step(a.page, "Clap", 5)).toHaveAttribute("aria-pressed", "true", { timeout: SYNC_MS });
  await a.page.locator(".sequencer .panel-head h2").click(); // focus away from the steps
  await a.page.keyboard.press("Control+z");
  await expect(step(b.page, "Kick", 1)).toHaveAttribute("aria-pressed", "false", { timeout: SYNC_MS });
  await expect(step(b.page, "Clap", 5)).toHaveAttribute("aria-pressed", "true");
  await expectInSync(a.page, b.page);
  await a.close();
  await b.close();
});

test("when your partner deletes the pattern you're on, you're told and can restore it", async ({ browser }) => {
  const { a, link } = await newProject(browser);
  const b = await producer(browser, link, "Ben");
  await a.page.locator(".patternitem-main").first().click({ button: "right" });
  await a.page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(b.page.locator(".hintbar-hint")).toContainText("Pattern 1 was deleted", { timeout: SYNC_MS });
  await b.page.getByRole("button", { name: "Restore" }).click();
  await expect(a.page.locator(".patternitem-name")).toHaveText(["Pattern 1"], { timeout: SYNC_MS });
  await a.close();
  await b.close();
});

test("a link with the wrong key is refused", async ({ browser }) => {
  const { a, link } = await newProject(browser);
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(link.replace(/#k=.*/, "#k=AAAAAAAAAAAAAAAAAAAAAA"));
  await page.getByRole("textbox", { name: "Name" }).fill("Eve");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByText("This link no longer works. Ask for a new link.")).toBeVisible();
  await context.close();
  await a.close();
});

/** The colour a chip or the "You" button is drawn in, e.g. "pr-red". */
const personColor = (l: ReturnType<Page["locator"]>) =>
  l.evaluate((el) => (el as HTMLElement).style.getPropertyValue("--person").replace(/^var\(--|\)$/g, ""));

test("two people who pick the same colour: one switches, and both screens agree who is which", async ({ browser }) => {
  const { a, link } = await newProject(browser); // both producers keep the default (first) colour
  const b = await producer(browser, link, "Ben");
  await expect(a.page.locator(".presencechip-name")).toHaveText(["Ben"], { timeout: SYNC_MS });
  await expect
    .poll(async () => {
      const aYou = await personColor(a.page.locator(".topbar-you"));
      const bYou = await personColor(b.page.locator(".topbar-you"));
      const aSeesB = await personColor(a.page.locator(".presencechip"));
      const bSeesA = await personColor(b.page.locator(".presencechip"));
      return aYou !== bYou && aSeesB === bYou && bSeesA === aYou;
    }, { timeout: SYNC_MS })
    .toBe(true);
  await a.close();
  await b.close();
});

test("each note records who added it: Ben's step carries Ben's id on Ada's screen too", async ({ browser }) => {
  const { a, link } = await newProject(browser);
  const b = await producer(browser, link, "Ben");
  await step(b.page, "Clap", 5).click();
  const benId = await b.page.evaluate(() => (JSON.parse(localStorage.getItem("dawble:user")!) as { id: string }).id);
  await expect
    .poll(async () => (await notesOf(a.page)).map((n) => (n.note as { by?: string }).by), { timeout: SYNC_MS })
    .toEqual([benId]);
  await a.close();
  await b.close();
});

test("you can see which step your partner is pointing at, outlined in their colour", async ({ browser }) => {
  const { a, link } = await newProject(browser);
  const b = await producer(browser, link, "Ben");
  await step(b.page, "Closed hat", 7).hover();
  await expect(step(a.page, "Closed hat", 7)).toHaveAttribute("data-mark", "true", { timeout: SYNC_MS });
  await b.page.locator(".sequencer .panel-head h2").hover(); // pointer leaves the steps
  await expect(step(a.page, "Closed hat", 7)).not.toHaveAttribute("data-mark", "true", { timeout: SYNC_MS });
  await a.close();
  await b.close();
});

test("partners' cursors: their arrow and name on the same step and the same Arrangement tick; the chip says which panel they're in", async ({ browser }) => {
  const { a, link } = await newProject(browser);
  const b = await producer(browser, link, "Ben");
  const chip = a.page.locator(".presencechip", { hasText: "Ben" });

  // Sequencer: Ben points at the middle of Hat step 7; Ada sees his arrow's tip there.
  const target = (await step(b.page, "Closed hat", 7).boundingBox())!;
  await b.page.mouse.move(target.x + target.width / 2, target.y + target.height / 2);
  await expect(chip).toContainText("in Sequencer", { timeout: SYNC_MS });
  const cursor = a.page.locator(".partnercursor[data-name='Ben']");
  await expect(cursor).toBeVisible({ timeout: SYNC_MS });
  const here = (await step(a.page, "Closed hat", 7).boundingBox())!;
  await expect
    .poll(async () => {
      const box = (await cursor.boundingBox())!;
      return Math.abs(box.x - (here.x + here.width / 2)) + Math.abs(box.y - (here.y + here.height / 2));
    }, { timeout: SYNC_MS })
    .toBeLessThan(3);
  await expect(cursor.locator("span")).toHaveText("Ben");

  // Arrangement: Ben points at bar 3 (tick 7680) halfway down track 2. Ada's canvas has his
  // colour inside the arrow drawn there.
  const scroller = b.page.locator(".arrangement-scroller");
  const box = (await scroller.boundingBox())!;
  await b.page.mouse.move(box.x + 104 + 2 * 48, box.y + 20 + 40 + 20);
  await expect(chip).toContainText("in Arrangement", { timeout: SYNC_MS });
  await expect(cursor).toHaveCount(0); // gone from the Sequencer
  const peerPointer = () =>
    a.page.evaluate(() => (window as unknown as { __dawble: { peers(): { pointer: { panel: string; x: number; y: number } | null }[] } }).__dawble.peers()[0]!.pointer);
  await expect.poll(peerPointer, { timeout: SYNC_MS }).toEqual({ panel: "arrangement", x: 7680, y: 1.5, patternId: null, ch: null });
  const drawn = await a.page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>(".arrangement-canvas")!;
    const dpr = window.devicePixelRatio || 1;
    const scroll = document.querySelector<HTMLElement>(".arrangement-scroller")!;
    // Tip at (104 + 96 - scrollLeft, 20 + 1.5 * 40 - scrollTop); a point inside the arrow is 2 px right, 7 px down.
    const x = Math.round(104 + 96 - scroll.scrollLeft) + 2.5;
    const y = Math.round(20 + 60 - scroll.scrollTop) + 7.5;
    const [r, g, b] = canvas.getContext("2d")!.getImageData(Math.round(x * dpr), Math.round(y * dpr), 1, 1).data;
    const color = (window as unknown as { __dawble: { peers(): { user: { color: string } }[] } }).__dawble.peers()[0]!.user.color;
    // The theme's colour as the canvas paints it (tokens are oklch).
    const one = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
    one.fillStyle = getComputedStyle(document.documentElement).getPropertyValue(`--${color}`).trim();
    one.fillRect(0, 0, 1, 1);
    const want = [...one.getImageData(0, 0, 1, 1).data].slice(0, 3);
    return { got: [r, g, b], want };
  });
  for (let i = 0; i < 3; i++) expect(Math.abs(drawn.got[i]! - drawn.want[i]!)).toBeLessThan(8);

  // Off the editors (the top bar): the pointer goes, the chip keeps the last panel.
  await b.page.locator(".topbar").hover({ position: { x: 5, y: 5 } });
  await expect.poll(peerPointer, { timeout: SYNC_MS }).toBeNull();
  await expect(chip).toContainText("in Arrangement");
  await a.close();
  await b.close();
});

test("New link (finding 36): the old link stops working for the partner; the new one works; the maker stays connected", async ({ browser }) => {
  const { a, link } = await newProject(browser);
  const b = await producer(browser, link, "Ben");
  await a.page.getByRole("button", { name: "Invite", exact: true }).click();
  const popup = a.page.getByRole("dialog", { name: "Invite link" });
  await popup.getByRole("button", { name: "New link" }).click();
  await expect(popup.getByRole("alert")).toContainText("stop working");
  await popup.getByRole("button", { name: "Make the new link" }).click();
  const field = popup.getByRole("textbox", { name: "Invite link" });
  await expect(field).not.toHaveValue(link);
  const fresh = await field.inputValue();
  await popup.getByRole("button", { name: "Done" }).click();
  // Ben, on the old link, is told it no longer works; Ada is synced again.
  await expect(b.page.locator(".connstatus")).toContainText("This link no longer works", { timeout: 15_000 });
  await expect(a.page.locator(".connstatus")).toContainText("Synced", { timeout: 15_000 });
  // Someone with the new link joins and sees Ada's edits.
  await step(a.page, "Kick", 5).click();
  const c = await producer(browser, fresh, "Cal");
  await expect(step(c.page, "Kick", 5)).toHaveAttribute("aria-pressed", "true", { timeout: SYNC_MS });
  await a.close();
  await b.close();
  await c.close();
});

test("Invite shows a popup with the link; Leave goes to the start page, which lists the project", async ({ browser }) => {
  const { a } = await newProject(browser);
  await a.page.getByRole("button", { name: "Invite", exact: true }).click();
  const popup = a.page.getByRole("dialog", { name: "Invite link" });
  await expect(popup).toBeVisible();
  await expect(popup.getByRole("textbox", { name: "Invite link" })).toHaveValue(/\/p\/[A-Za-z0-9_-]{12}#k=/);
  await popup.getByRole("button", { name: "Done" }).click();
  await expect(popup).toBeHidden();
  await a.page.getByRole("button", { name: "Leave", exact: true }).click();
  await a.page.waitForURL(/\/$/);
  const list = a.page.getByRole("region", { name: "Recent projects" });
  await expect(list.getByRole("link")).toHaveCount(1);
  await list.getByRole("link").click();
  await expect(a.page.getByRole("button", { name: "Kick step 1", exact: true })).toBeVisible();
  await a.close();
});

test("play together: only after the partner accepts; then play and stop are shared", async ({ browser }) => {
  const { a, link } = await newProject(browser);
  const b = await producer(browser, link, "Ben");
  await step(a.page, "Kick", 1).click();
  await a.page.getByRole("button", { name: "Play together" }).click();
  await expect(a.page.getByRole("button", { name: "Waiting for Ben" })).toBeVisible({ timeout: SYNC_MS });
  const invitation = b.page.getByRole("alertdialog", { name: "Play together" });
  await expect(invitation).toBeVisible({ timeout: SYNC_MS });
  await invitation.getByRole("button", { name: "Accept" }).click();
  await expect(a.page.getByRole("button", { name: "Playing together" })).toBeVisible({ timeout: SYNC_MS });
  await expect(b.page.getByRole("button", { name: "Playing together" })).toBeVisible({ timeout: SYNC_MS });

  await a.page.getByRole("button", { name: "Play", exact: true }).click();
  await expect(b.page.getByRole("button", { name: "Pause", exact: true })).toBeVisible({ timeout: SYNC_MS });
  // Both screens are at (nearly) the same place in the loop at the same moment. Each read comes
  // with the shared server clock, so the time between the two reads doesn't count as drift.
  const pos = (p: Page) =>
    p.evaluate(() => (window as unknown as { __dawble: { positionAt(): { tick: number | null; server: number } } }).__dawble.positionAt());
  await a.page.waitForTimeout(600);
  const [pa, pb] = await Promise.all([pos(a.page), pos(b.page)]);
  const loop = 3840;
  const ticksPerMs = (120 / 60) * 960 / 1000;
  const raw = pa.tick! - pb.tick! - (pa.server - pb.server) * ticksPerMs;
  const diff = Math.abs(((raw % loop) + loop + loop / 2) % loop - loop / 2);
  expect(diff).toBeLessThan(120); // 1/32 note at 120 BPM is about 62 ms

  await b.page.keyboard.press("Space"); // Ben stops: Ada stops too
  await expect(a.page.getByRole("button", { name: "Play", exact: true })).toBeVisible({ timeout: SYNC_MS });

  await b.page.getByRole("button", { name: "Playing together" }).click(); // Ben ends it
  await expect(a.page.getByRole("button", { name: "Play together" })).toBeVisible({ timeout: SYNC_MS });
  await a.page.getByRole("button", { name: "Play", exact: true }).click();
  await b.page.waitForTimeout(500);
  await expect(b.page.getByRole("button", { name: "Play", exact: true })).toBeVisible();
  await a.close();
  await b.close();
});

test("clips in the Arrangement and channel settings reach the partner; muted notes too", async ({ browser }) => {
  const { a, link } = await newProject(browser);
  const b = await producer(browser, link, "Ben");
  // Ada places the pattern on track 1 at bar 1 and turns the Kick down.
  const scroller = a.page.locator(".arrangement-scroller");
  const box = (await scroller.boundingBox())!;
  await a.page.mouse.click(box.x + 104 + 4, box.y + 20 + 20);
  const kick = a.page.getByRole("slider", { name: "Kick volume" });
  await kick.focus();
  await a.page.keyboard.press("Shift+ArrowDown");
  await expect(b.page.getByRole("slider", { name: "Kick volume" })).toHaveAttribute("aria-valuenow", "90", { timeout: SYNC_MS });
  await expect(b.page.getByRole("region", { name: "Arrangement" }).locator(".panel-sub")).toHaveText("1 bar", { timeout: SYNC_MS });
  await expect
    .poll(() => b.page.evaluate(() => (window as unknown as { __dawble: { store: { get(): { clips: unknown[] } } } }).__dawble.store.get().clips.length), { timeout: SYNC_MS })
    .toBe(1);
  // Ben mutes a note with the Mute tool; Ada sees it muted.
  await step(b.page, "Keys", 1).click();
  await b.page.keyboard.press("t");
  const at = await gridPoint(b.page, 0, 60);
  await b.page.mouse.click(at.x, at.y);
  await expect
    .poll(
      () =>
        a.page.evaluate(() =>
          (window as unknown as { __dawble: { store: { get(): { patterns: { notes: { note: { mute?: boolean } }[] }[] } } } }).__dawble.store
            .get()
            .patterns[0]!.notes.some((n) => n.note.mute === true),
        ),
      { timeout: SYNC_MS },
    )
    .toBe(true);
  await expectInSync(a.page, b.page);
  await a.close();
  await b.close();
});

test("a clip your partner is holding can't be deleted or erased (Delete key, right-drag)", async ({ browser }) => {
  const { a, link } = await newProject(browser);
  const b = await producer(browser, link, "Ben");
  const point = async (p: Page, bar: number, track: number) => {
    const box = (await p.locator(".arrangement-scroller").boundingBox())!;
    return { x: box.x + 104 + bar * 48 + 6, y: box.y + 20 + track * 40 + 20 };
  };
  const count = (p: Page) => p.evaluate(() => (window as unknown as { __dawble: { store: { get(): { clips: unknown[] } } } }).__dawble.store.get().clips.length);
  const at = await point(a.page, 0, 0);
  await a.page.mouse.click(at.x, at.y);
  await expect.poll(() => count(b.page), { timeout: SYNC_MS }).toBe(1);
  await a.page.mouse.move(at.x, at.y);
  await a.page.mouse.down(); // Ada holds the clip
  const bAt = await point(b.page, 0, 0);
  await b.page.mouse.move(bAt.x, bAt.y);
  await expect(b.page.locator(".arrangement-scroller")).toHaveAttribute("data-hint", /Ada is moving this clip/, { timeout: SYNC_MS });
  // Ben selects everything and presses Delete; then right-drags across it.
  await b.page.locator(".arrangement-scroller").click({ position: { x: 300, y: 150 } });
  await b.page.keyboard.press("Control+a");
  await b.page.keyboard.press("Delete");
  await b.page.mouse.move(bAt.x - 4, bAt.y);
  await b.page.mouse.down({ button: "right" });
  await b.page.mouse.move(bAt.x + 30, bAt.y, { steps: 4 });
  await b.page.mouse.up({ button: "right" });
  expect(await count(b.page)).toBe(1);
  await a.page.mouse.up();
  await expect.poll(() => count(a.page), { timeout: SYNC_MS }).toBe(1);
  await a.close();
  await b.close();
});

test("a clip your partner is holding is locked, and their drag shows on your screen", async ({ browser }) => {
  const { a, link } = await newProject(browser);
  const b = await producer(browser, link, "Ben");
  const point = async (p: Page, bar: number, track: number) => {
    const box = (await p.locator(".arrangement-scroller").boundingBox())!;
    // The middle of a one-bar clip: its first and last 10 px trim and resize it.
    return { x: box.x + 104 + bar * 48 + 20, y: box.y + 20 + track * 40 + 20 };
  };
  const clipsOf = (p: Page) =>
    p.evaluate(() => (window as unknown as { __dawble: { store: { get(): { clips: { clip: { tick: number; track: number } }[] } } } }).__dawble.store.get().clips.map((c) => c.clip));
  const at = await point(a.page, 0, 0);
  await a.page.mouse.click(at.x - 14, at.y); // placed at the start of bar 1
  await expect.poll(async () => (await clipsOf(b.page)).length, { timeout: SYNC_MS }).toBe(1);

  await a.page.mouse.move(at.x, at.y);
  await a.page.mouse.down(); // Ada holds the clip
  await a.page.mouse.move(at.x + 48, at.y + 40, { steps: 6 }); // and drags it one bar (48 px) to bar 2, track 2
  const bAt = await point(b.page, 0, 0);
  await b.page.mouse.move(bAt.x, bAt.y);
  await expect(b.page.locator(".arrangement-scroller")).toHaveAttribute("data-hint", /Ada is moving this clip/, { timeout: SYNC_MS });
  // Ben tries to drag it: nothing happens.
  await b.page.mouse.down();
  await b.page.mouse.move(bAt.x + 150, bAt.y + 80, { steps: 5 });
  await b.page.mouse.up();
  expect((await clipsOf(b.page))[0]).toMatchObject({ tick: 0, track: 0 });
  // Ada's drag preview reached Ben before she let go: the clip where she's dragging it to.
  await expect
    .poll(
      () =>
        b.page.evaluate(() =>
          (window as unknown as { __dawble: { peers(): { clipDrag: { clips: { tick: number; track: number }[] } | null }[] } }).__dawble
            .peers()
            .flatMap((p) => p.clipDrag?.clips ?? []),
        ),
      { timeout: SYNC_MS },
    )
    .toEqual([expect.objectContaining({ tick: 3840, track: 1 })]);

  await a.page.mouse.up();
  await expect.poll(async () => (await clipsOf(b.page))[0], { timeout: SYNC_MS }).toMatchObject({ tick: 3840, track: 1 });
  await expectInSync(a.page, b.page);
  await a.close();
  await b.close();
});

/** The shared project as one producer sees it, through the dev hook. */
type Shared = {
  key: { root: number; scale: string } | null;
  trackNames: (string | null)[];
  channels: { ch: number; vol: number; pan: number; root: number; fine: number }[];
  clips: { clip: { pattern: string; track: number } }[];
  patterns: { id: string; name: string; deleted: number | null; notes: { note: { ch: number } }[] }[];
};
const shared = (p: Page) =>
  p.evaluate(() => (window as unknown as { __dawble: { store: { get(): Shared } } }).__dawble.store.get());

test("track names, the key, tuning and Split by channel reach the partner; layout and theme stay on each screen", async ({ browser }) => {
  const { a, link } = await newProject(browser);
  const b = await producer(browser, link, "Ben");
  // Ada: a beat on two channels, placed in the Arrangement.
  await step(a.page, "Kick", 1).click();
  await step(a.page, "Closed hat", 3).click();
  const box = (await a.page.locator(".arrangement-scroller").boundingBox())!;
  await a.page.mouse.click(box.x + 104 + 6, box.y + 20 + 20);

  // Ben names track 1, sets the key, and tunes the 808 down an octave.
  const bBox = (await b.page.locator(".arrangement-scroller").boundingBox())!;
  await b.page.mouse.dblclick(bBox.x + 60, bBox.y + 20 + 20);
  await b.page.getByRole("textbox", { name: "Name of track 1" }).fill("Drums");
  await b.page.keyboard.press("Enter");
  await b.page.getByRole("region", { name: "Piano Roll" }).getByRole("combobox", { name: "Scale" }).selectOption({ label: "Minor" });
  await b.page.getByRole("region", { name: "Piano Roll" }).getByRole("combobox", { name: "Key" }).selectOption({ label: "A" });
  await b.page.getByRole("button", { name: "808", exact: true }).click({ button: "right" });
  await b.page.getByRole("menuitem", { name: "Channel settings…" }).click();
  await b.page.getByRole("combobox", { name: "808 root note" }).selectOption({ label: "C6" });
  await b.page.keyboard.press("Escape");

  await expect.poll(async () => (await shared(a.page)).trackNames[0], { timeout: SYNC_MS }).toBe("Drums");
  await expect.poll(async () => (await shared(a.page)).key, { timeout: SYNC_MS }).toEqual({ root: 9, scale: "minor" });
  await expect.poll(async () => (await shared(a.page)).channels.find((c) => c.ch === 3)!.root, { timeout: SYNC_MS }).toBe(72);
  await expect(a.page.getByRole("region", { name: "Piano Roll" }).getByRole("combobox", { name: "Scale" })).toHaveValue("minor");

  // Ada splits the pattern by channel: Ben sees two new patterns, and the clip became two clips.
  await a.page.locator(".patternitem-main").first().click({ button: "right" });
  await a.page.getByRole("menuitem", { name: "Split by channel" }).click();
  await expect.poll(async () => (await shared(b.page)).clips.length, { timeout: SYNC_MS }).toBe(2);
  const after = await shared(b.page);
  const live = after.patterns.filter((p) => p.deleted === null);
  expect(live.map((p) => p.name)).toEqual(["Pattern 1 - Kick", "Pattern 1 - Closed hat"]);
  expect(live.map((p) => p.notes.map((n) => n.note.ch))).toEqual([[0], [2]]);
  expect(after.clips.map((c) => c.clip.track).sort()).toEqual([0, 1]);
  await expect(b.page.locator(".patternitem-name")).toHaveText(["Pattern 1 - Kick", "Pattern 1 - Closed hat"]);

  // Each screen's layout and theme are its own.
  await a.page.getByRole("region", { name: "Piano Roll" }).getByRole("button", { name: "Float" }).click();
  await a.page.getByRole("button", { name: "Theme" }).click();
  await a.page.getByRole("menuitemradio", { name: "Light" }).click();
  await a.page.getByRole("button", { name: "Close Arrangement" }).click();
  await b.page.waitForTimeout(500);
  await expect(b.page.locator(".studio-slot[data-floating]")).toHaveCount(0);
  await expect(b.page.locator(".arrangement")).toBeVisible();
  expect(await b.page.evaluate(() => document.documentElement.dataset.theme)).toBe("dark");

  // Ada undoes the split: both see the original pattern and its single clip again.
  await a.page.keyboard.press("Control+z");
  await expect.poll(async () => (await shared(b.page)).clips.map((c) => c.clip.pattern).length, { timeout: SYNC_MS }).toBe(1);
  await expect(b.page.locator(".patternitem-name")).toHaveText(["Pattern 1"]);
  await expectInSync(a.page, b.page);
  await a.close();
  await b.close();
});

test("play together in Song mode: the partner switches to Song mode and plays the song in step", async ({ browser }) => {
  const { a, link } = await newProject(browser);
  const b = await producer(browser, link, "Ben");
  await step(a.page, "Kick", 1).click();
  const box = (await a.page.locator(".arrangement-scroller").boundingBox())!;
  await a.page.mouse.click(box.x + 104 + 6, box.y + 20 + 20);
  await expect.poll(async () => (await shared(b.page)).clips.length, { timeout: SYNC_MS }).toBe(1);
  await a.page.getByRole("button", { name: "Play together" }).click();
  await b.page.getByRole("alertdialog", { name: "Play together" }).getByRole("button", { name: "Accept" }).click();
  await expect(a.page.getByRole("button", { name: "Playing together" })).toBeVisible({ timeout: SYNC_MS });

  await a.page.getByRole("button", { name: "Song", exact: true }).click();
  await a.page.getByRole("button", { name: "Play", exact: true }).click();
  await expect(b.page.getByRole("button", { name: "Song", exact: true })).toHaveAttribute("aria-pressed", "true", { timeout: SYNC_MS });
  await expect(b.page.getByRole("button", { name: "Pause", exact: true })).toBeVisible({ timeout: SYNC_MS });
  const pos = (p: Page) =>
    p.evaluate(() => (window as unknown as { __dawble: { positionAt(): { tick: number | null; server: number } } }).__dawble.positionAt());
  await a.page.waitForTimeout(600);
  const [pa, pb] = await Promise.all([pos(a.page), pos(b.page)]);
  const loop = 3840; // a one-bar song
  const raw = pa.tick! - pb.tick! - (pa.server - pb.server) * ((120 / 60) * 960 / 1000);
  expect(Math.abs(((raw % loop) + loop + loop / 2) % loop - loop / 2)).toBeLessThan(120);
  // Ben's engine is playing the song (the clip's notes), not the pattern.
  const keys = await b.page.evaluate(() => (window as unknown as { __dawble: { scheduledEvents: { key: string }[] } }).__dawble.scheduledEvents.map((e) => e.key));
  expect(keys.some((k) => k.includes("/"))).toBe(true);
  await a.page.keyboard.press("Space");
  await expect(b.page.getByRole("button", { name: "Play", exact: true })).toBeVisible({ timeout: SYNC_MS });
  await a.close();
  await b.close();
});


test("channels: both add one at once and keep both; a partner's new channel, its steps and a delete all arrive", async ({ browser }) => {
  const { a, link } = await newProject(browser);
  const b = await producer(browser, link, "Ben");
  const names = (p: Page) => p.locator(".seqrow-name");
  // Both add a channel at (nearly) the same time.
  await Promise.all([
    (async () => {
      await a.page.getByRole("button", { name: "Add channel" }).click();
      await a.page.getByRole("menuitem", { name: "Keys" }).click();
    })(),
    (async () => {
      await b.page.getByRole("button", { name: "Add channel" }).click();
      await b.page.getByRole("menuitem", { name: "Hat", exact: true }).click();
    })(),
  ]);
  // A shared project starts with the ten template channels.
  await expect(names(a.page)).toHaveCount(12, { timeout: SYNC_MS });
  await expect(names(b.page)).toHaveCount(12, { timeout: SYNC_MS });
  // Ben turns on a step on Ada's new channel; Ada sees it.
  const adaKeys = b.page.locator(".seqrow").filter({ hasText: "Keys" }).last();
  await adaKeys.getByRole("button", { name: "Keys step 1", exact: true }).click();
  await expect(a.page.locator(".seqrow").filter({ hasText: "Keys" }).last().getByRole("button", { name: "Keys step 1", exact: true })).toHaveAttribute("aria-pressed", "true", { timeout: SYNC_MS });
  // Ada deletes the Clap channel; it disappears for Ben too.
  await a.page.getByRole("button", { name: "Clap", exact: true }).click({ button: "right" });
  await a.page.getByRole("menuitem", { name: "Delete channel" }).click();
  await expect(b.page.getByRole("button", { name: "Clap", exact: true })).toHaveCount(0, { timeout: SYNC_MS });
  await expectInSync(a.page, b.page);
  await a.close();
  await b.close();
});

/** Drops a short generated WAV file (a 220 Hz tone) on an element, as if dragged from the computer. */
async function dropWav(page: Page, target: import("@playwright/test").Locator, name: string, seconds = 0.25) {
  const handle = await page.evaluateHandle(
    ({ name, seconds }) => {
      const rate = 22050;
      const n = Math.round(rate * seconds);
      const bytes = new DataView(new ArrayBuffer(44 + n * 2));
      const text = (at: number, s: string) => [...s].forEach((c, i) => bytes.setUint8(at + i, c.charCodeAt(0)));
      text(0, "RIFF");
      bytes.setUint32(4, 36 + n * 2, true);
      text(8, "WAVE");
      text(12, "fmt ");
      bytes.setUint32(16, 16, true);
      bytes.setUint16(20, 1, true);
      bytes.setUint16(22, 1, true);
      bytes.setUint32(24, rate, true);
      bytes.setUint32(28, rate * 2, true);
      bytes.setUint16(32, 2, true);
      bytes.setUint16(34, 16, true);
      text(36, "data");
      bytes.setUint32(40, n * 2, true);
      for (let i = 0; i < n; i++) bytes.setInt16(44 + i * 2, Math.round(Math.sin((i / rate) * 2 * Math.PI * 220) * 12000), true);
      const dt = new DataTransfer();
      dt.items.add(new File([bytes.buffer], name, { type: "audio/wav" }));
      return dt;
    },
    { name, seconds },
  );
  await target.dispatchEvent("dragover", { dataTransfer: handle });
  await target.dispatchEvent("drop", { dataTransfer: handle });
}

const sampleStatus = (page: Page, id: string) =>
  page.evaluate((id) => (window as unknown as { __dawble: { samples: { status(id: string): string } } }).__dawble.samples.status(id), id);
const channelsOf = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { __dawble: { store: { get(): { channels: { ch: number; name: string; instrument: string; sample: string | null; deleted: number | null }[]; samples: { id: string; info: { name: string } }[] } } } }).__dawble.store.get(),
  );

test("samples: a file dropped on a channel loads into it; the partner's browser downloads it from the room", async ({ browser }) => {
  const { a, link } = await newProject(browser);
  const b = await producer(browser, link, "Ben");
  await dropWav(a.page, a.page.locator(".seqrow").filter({ hasText: "Clap" }), "Rim shot.wav");
  await expect(a.page.getByRole("button", { name: "Rim shot", exact: true })).toBeVisible({ timeout: SYNC_MS });
  const snap = await channelsOf(a.page);
  const ch = snap.channels.find((c) => c.name === "Rim shot")!;
  expect(ch).toMatchObject({ ch: 1, instrument: "sampler" });
  expect(snap.samples.map((s) => s.info.name)).toEqual(["Rim shot.wav"]);
  await expect.poll(() => sampleStatus(a.page, ch.sample!), { timeout: 5_000 }).toBe("local");
  // Ben's screen shows the channel and fetches the file from the room.
  await expect(b.page.getByRole("button", { name: "Rim shot", exact: true })).toBeVisible({ timeout: SYNC_MS });
  await expect.poll(() => sampleStatus(b.page, ch.sample!), { timeout: 10_000 }).toBe("local");
  // A file dropped below the channels becomes a new Sampler channel.
  await dropWav(a.page, a.page.locator(".sequencer-add"), "Vox chop.wav");
  await expect(b.page.getByRole("button", { name: "Vox chop", exact: true })).toBeVisible({ timeout: SYNC_MS });
  await expectInSync(a.page, b.page);
  await a.close();
  await b.close();
});

test("a connection that goes silent without closing is noticed and reconnected (no false Synced)", async ({ browser }) => {
  const { a, link } = await newProject(browser);
  await a.close();
  const context = await browser.newContext();
  let silent = false;
  // A router that stops passing anything, without closing the connection.
  await context.routeWebSocket(/\/parties\//, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((m) => {
      if (!silent) server.send(m);
    });
    server.onMessage((m) => {
      if (!silent) ws.send(m);
    });
  });
  // In development builds the silence limit can be shortened for tests (30 s normally).
  await context.addInitScript(() => localStorage.setItem("dawble:silent-ms", "3000"));
  const page = await context.newPage();
  await page.goto(link);
  await page.getByRole("textbox", { name: "Name" }).fill("Cy");
  await page.getByRole("button", { name: "Continue" }).click();
  const status = page.locator(".connstatus");
  await expect(status).toContainText("Synced", { timeout: 10_000 });
  silent = true;
  await expect(status).not.toContainText("Synced", { timeout: 8_000 });
  silent = false;
  await expect(status).toContainText("Synced", { timeout: 15_000 });
  await context.close();
});

test("when this browser's storage won't open, a shared project still opens from the server, and says so", async ({ browser }) => {
  const { a, link } = await newProject(browser);
  await step(a.page, "Kick", 3).click();
  const context = await browser.newContext();
  // Storage that never opens (as when site data is blocked): indexedDB.open never answers.
  await context.addInitScript(() => {
    indexedDB.open = () => ({}) as IDBOpenDBRequest;
  });
  const page = await context.newPage();
  await page.goto(link);
  await page.getByRole("textbox", { name: "Name" }).fill("Dee");
  await page.getByRole("button", { name: "Continue" }).click();
  // After the 8 s wait for storage, the project opens from the server with Ada's step.
  await expect(step(page, "Kick", 3)).toHaveAttribute("data-on", "true", { timeout: 20_000 });
  await expect(page.locator(".hintbar")).toContainText("Not saved on this device", { timeout: 5_000 });
  await context.close();
  await a.close();
});

test("removing a project from the start page's list asks first (it deletes this browser's key)", async ({ browser }) => {
  const { a } = await newProject(browser);
  await a.page.getByRole("button", { name: "Leave", exact: true }).click();
  await a.page.waitForURL(/\/$/);
  const list = a.page.getByRole("region", { name: "Recent projects" });
  await expect(list.getByRole("link")).toHaveCount(1);
  await list.getByRole("button", { name: "Remove from this list" }).click();
  await expect(list).toContainText("Opening it again needs the invite link");
  await list.getByRole("button", { name: "Keep" }).click();
  await expect(list.getByRole("link")).toHaveCount(1);
  await list.getByRole("button", { name: "Remove from this list" }).click();
  await list.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(list.getByRole("link")).toHaveCount(0);
  await a.close();
});

test("Backups: restoring one reaches your partner, and the project before it becomes the newest backup", async ({ browser }) => {
  const { a, link } = await newProject(browser);
  const b = await producer(browser, link, "Ben");
  const bpm = (p: Page) => p.evaluate(() => (window as unknown as { __dawble: { store: { get(): { bpm: number } } } }).__dawble.store.get().bpm);
  const start = await bpm(a.page);
  await a.page.evaluate(() => (window as unknown as { __dawble: { commands: { setBpm(v: number): void } } }).__dawble.commands.setBpm(150));
  await expect.poll(() => bpm(b.page), { timeout: SYNC_MS }).toBe(150);
  await a.page.getByRole("button", { name: "Export", exact: true }).click();
  await a.page.getByRole("menuitem", { name: "Backups…" }).click();
  const dialog = a.page.getByRole("dialog", { name: "Backups" });
  // The backup made when the project was created (tempo as it started).
  const restoreButtons = dialog.getByRole("button", { name: /^Restore the backup from/ });
  await expect(restoreButtons.first()).toBeVisible();
  await restoreButtons.last().click();
  await dialog.getByRole("button", { name: "Restore", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => bpm(b.page), { timeout: SYNC_MS }).toBe(start);
  await expect(a.page.locator(".hintbar")).toContainText("Restored the backup");
  // Undo the restore: the newest backup is the project just before it.
  await a.page.getByRole("button", { name: "Export", exact: true }).click();
  await a.page.getByRole("menuitem", { name: "Backups…" }).click();
  await dialog.getByRole("button", { name: /^Restore the backup from/ }).first().click();
  await dialog.getByRole("button", { name: "Restore", exact: true }).click();
  await expect.poll(() => bpm(b.page), { timeout: SYNC_MS }).toBe(150);
  await a.close();
  await b.close();
});

test("a project opened here before opens from this device's copy when the server can't be reached (finding 8)", async ({ browser }) => {
  const { a, link } = await newProject(browser);
  await step(a.page, "Kick", 5).click();
  // The step is saved on this device; then the server stops answering.
  await a.page.waitForTimeout(500);
  let blocked = 0;
  await a.page.route("**/api/rooms/**", (route) => {
    blocked++;
    return route.abort("internetdisconnected");
  });
  await a.page.goto("about:blank");
  await a.page.goto(link);
  await expect(step(a.page, "Kick", 5)).toHaveAttribute("data-on", "true", { timeout: 15_000 });
  expect(blocked).toBeGreaterThan(0);
  await expect(a.page.locator(".connstatus")).not.toContainText("Synced");
  // It can be edited, and the edit reaches the server once it answers again.
  await step(a.page, "Kick", 9).click();
  await a.page.unroute("**/api/rooms/**");
  const b = await producer(browser, link, "Ben");
  await expect(step(b.page, "Kick", 9)).toHaveAttribute("data-on", "true", { timeout: 20_000 });
  await a.close();
  await b.close();
});
