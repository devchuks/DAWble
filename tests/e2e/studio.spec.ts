/**
 * Single-user browser tests for the M0 screen (docs/07-testing.md, layer 3).
 * They click the real UI and read results from the project store through the dev-only
 * `window.__dawble` hook, so assertions check stored data, not just pixels.
 */
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { biquadDb, eqBands } from "../../src/audio/effects/curves";

const STEP = 240;

/** The stored notes of the first live pattern, as plain objects. */
async function notes(page: Page) {
  return page.evaluate(() => {
    const d = (window as unknown as { __dawble: { store: { get(): { patterns: { deleted: number | null; notes: { id: string; note: { ch: number; tick: number; len: number; pitch: number; vel: number } }[] }[] } } } }).__dawble;
    return d.store.get().patterns.find((p) => p.deleted === null)!.notes.map((n) => n.note);
  });
}

/** The Piano Roll panel (the Arrangement has its own zoom and snap controls). */
const pianoRoll = (page: Page) => page.getByRole("region", { name: "Piano Roll" });

async function hintText(page: Page) {
  return (await page.locator(".hintbar-hint").innerText()).replace(/\s+/g, " ").trim();
}

/** Screen position of a tick and pitch inside the Piano Roll grid. */
async function gridPoint(page: Page, tick: number, pitch: number) {
  const scroller = page.locator(".pianoroll-scroller");
  const box = (await scroller.boundingBox())!;
  const { width, scrollTop, scrollLeft } = await scroller.evaluate((el) => ({
    width: el.clientWidth,
    scrollTop: el.scrollTop,
    scrollLeft: el.scrollLeft,
  }));
  const loopTicks = 16 * STEP;
  const px = (width - 56 - 8) / loopTicks;
  return {
    x: box.x + 56 + tick * px - scrollLeft + 3,
    y: box.y + 20 + (127 - pitch) * 14 - scrollTop + 7,
  };
}


/** Opens the starter kit's folders in the sound browser (they start closed; tests share a browser profile, so some may be open). */
async function openKit(page: Page, ...groups: string[]) {
  const browser = page.getByRole("navigation", { name: "Browser" });
  for (const name of ["Starter kit", ...groups]) {
    const folder = browser.getByRole("button", { name: new RegExp(`^${name}`) });
    if ((await folder.getAttribute("aria-expanded")) !== "true") await folder.click();
  }
}

test.beforeEach(async ({ page }) => {
  await page.goto("/device"); // the project saved only on this device
  await expect(page.getByRole("button", { name: "Kick step 1", exact: true })).toBeVisible();
});

test("a fresh project opens with one empty pattern and a sync code", async ({ page }) => {
  await expect(page.locator(".patternitem-name")).toHaveText(["Pattern 1"]);
  await expect(page.locator(".connstatus")).toContainText("Saved on this device");
  await expect(page.locator(".connstatus-code")).toHaveText(/^[0-9a-f]{6}$/);
  expect(await notes(page)).toEqual([]);
});

test("a project saved by a newer version is read-only until reloaded", async ({ page }) => {
  await expect(page.getByRole("alert")).toHaveCount(0);
  // Stands in for a newer DAWble writing the project.
  await page.evaluate(() => {
    const doc = (window as unknown as { __dawble: { store: { doc: { transact(fn: () => void): void; getMap(n: string): Map<string, unknown> } } } }).__dawble.store.doc;
    doc.transact(() => doc.getMap("meta").set("schemaVersion", 999));
  });
  await expect(page.getByRole("alert")).toContainText("saved by a newer version");
  await expect(page.getByRole("button", { name: "Reload to edit" })).toBeVisible();
  await page.getByRole("button", { name: "Kick step 1", exact: true }).click();
  expect(await notes(page)).toEqual([]);
});

test("painting steps is one edit: one Ctrl+Z clears them all, Ctrl+Shift+Z brings them back", async ({ page }) => {
  const first = page.getByRole("button", { name: "Kick step 1", exact: true });
  const fourth = page.getByRole("button", { name: "Kick step 4", exact: true });
  await first.hover();
  await page.mouse.down();
  await fourth.hover();
  await page.mouse.up();
  expect((await notes(page)).map((n) => n.tick)).toEqual([0, 240, 480, 720]);

  await page.locator(".pianoroll-scroller").hover({ position: { x: 5, y: 5 } }); // move off the steps
  await page.keyboard.press("Control+z");
  expect(await notes(page)).toEqual([]);
  expect(await hintText(page)).toContain("Undid: Add 4 steps");

  await page.keyboard.press("Control+Shift+z");
  expect(await notes(page)).toHaveLength(4);
});

test("every channel's default note is C5 (FL naming, MIDI 60)", async ({ page }) => {
  for (const name of ["Kick", "Clap", "Hat", "808", "Keys"]) {
    await page.getByRole("button", { name: `${name} step 1`, exact: true }).click();
  }
  const pitches = (await notes(page)).map((n) => n.pitch);
  expect(pitches).toEqual([60, 60, 60, 60, 60]);
});

test("Piano Roll: click adds, drag moves, right-click deletes", async ({ page }) => {
  const at = await gridPoint(page, 0, 64);
  await page.mouse.click(at.x, at.y);
  let stored = await notes(page);
  expect(stored).toHaveLength(1);
  expect(stored[0]).toMatchObject({ ch: 4, tick: 0, pitch: 64, len: STEP });

  const to = await gridPoint(page, 4 * STEP, 67);
  await page.mouse.move(at.x + 2, at.y);
  await page.mouse.down();
  await page.mouse.move(to.x + 2, to.y, { steps: 8 });
  await page.mouse.up();
  stored = await notes(page);
  expect(stored[0]).toMatchObject({ tick: 4 * STEP, pitch: 67 });

  await page.mouse.click(to.x + 2, to.y, { button: "right" });
  expect(await notes(page)).toEqual([]);
});

test("playback books notes, and an edit while playing is booked within the same loop", async ({ page }) => {
  for (const step of [1, 5, 9, 13]) await page.getByRole("button", { name: `Kick step ${step}`, exact: true }).click();
  await page.keyboard.press("Space");
  await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
  await page.waitForTimeout(600);

  const before = await page.evaluate(() => (window as unknown as { __dawble: { scheduledEvents: unknown[] } }).__dawble.scheduledEvents.length);
  expect(before).toBeGreaterThan(0);
  for (let step = 1; step <= 16; step++) await page.getByRole("button", { name: `Hat step ${step}`, exact: true }).click();
  await page.waitForTimeout(300);

  const log = await page.evaluate(() =>
    (window as unknown as { __dawble: { scheduledEvents: { key: string; ch: number }[] } }).__dawble.scheduledEvents.map((e) => ({ key: e.key, ch: e.ch })),
  );
  expect(log.filter((e) => e.ch === 2).length).toBeGreaterThan(0);
  expect(new Set(log.map((e) => e.key)).size).toBe(log.length);
  await page.getByRole("button", { name: "Stop" }).click();
});

test("pause keeps the position and playhead; play resumes from there; stop resets", async ({ page }) => {
  await page.getByRole("button", { name: "Kick step 1", exact: true }).click();
  const readout = page.locator(".readout");
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await page.waitForTimeout(900);
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  const paused = await readout.innerText();
  expect(paused).not.toBe("01.1.000");
  await page.waitForTimeout(400);
  expect(await readout.innerText()).toBe(paused);
  await expect(page.locator(".pianoroll-playhead")).toBeVisible();

  await page.getByRole("button", { name: "Play", exact: true }).click();
  await page.waitForTimeout(250);
  expect((await readout.innerText()) >= paused).toBe(true);

  await page.getByRole("button", { name: "Stop" }).click();
  await expect(readout).toHaveText("01.1.000");
  await expect(page.locator(".pianoroll-playhead")).toBeHidden();
});

test("BPM: click to type a tempo, or pick a preset", async ({ page }) => {
  await page.getByRole("button", { name: /^Tempo:/ }).click();
  const box = page.getByRole("textbox", { name: /Tempo, type a value/ });
  await box.fill("95.5");
  await box.press("Enter");
  await expect(page.getByRole("button", { name: /^Tempo:/ })).toContainText("95.50");

  await page.getByRole("button", { name: /^Tempo:/ }).click();
  await page.getByRole("dialog", { name: "Tempo presets" }).getByRole("button", { name: "140", exact: true }).click();
  await expect(page.getByRole("button", { name: /^Tempo:/ })).toContainText("140.00");

  await page.getByRole("button", { name: /^Tempo:/ }).click();
  await box.fill("999");
  await expect(page.getByText("Enter a number from 40 to 240.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: /^Tempo:/ })).toContainText("140.00");
});

test("deleted patterns go to the bin and can be restored", async ({ page }) => {
  await page.locator(".patternitem-main").first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(page.locator(".patternpanel-bintoggle")).toContainText("1");
  await page.locator(".patternpanel-bintoggle").click();
  await page.getByRole("button", { name: "Restore" }).click();
  await expect(page.locator(".patternitem-name")).toHaveText(["Pattern 1"]);
});

test("work is saved on this device and survives a reload", async ({ page }) => {
  for (const step of [1, 3]) await page.getByRole("button", { name: `Clap step ${step}`, exact: true }).click();
  await page.waitForTimeout(300); // y-indexeddb writes after a short debounce
  await page.reload();
  await expect(page.getByRole("button", { name: "Clap step 3", exact: true })).toHaveAttribute("aria-pressed", "true");
  expect(await notes(page)).toHaveLength(2);
});

test("WAV export: at least one loop, ending after the last sound, as 16-bit stereo", async ({ page }) => {
  await page.getByRole("button", { name: "Kick step 1", exact: true }).click();
  const result = await page.evaluate(async () => {
    const d = (window as unknown as { __dawble: { store: { get(): { bpm: number; patterns: { id: string; deleted: number | null; lengthSteps: number }[] } }; renderWavBytes(id: string): Promise<number> } }).__dawble;
    const snap = d.store.get();
    const p = snap.patterns.find((x) => x.deleted === null)!;
    const loop = (p.lengthSteps * 240) / ((snap.bpm / 60) * 960);
    return { bytes: await d.renderWavBytes(p.id), loopBytes: 44 + Math.ceil(loop * 44100) * 4 };
  });
  // A kick on step 1 has died away by the loop's end: one loop exactly (the silence after is trimmed).
  expect(result.bytes).toBe(result.loopBytes);
  expect((result.bytes - 44) % 4).toBe(0); // whole 16-bit stereo frames
});

test("right-click a channel name to fill each N steps; it replaces the row and is one undo", async ({ page }) => {
  await page.getByRole("button", { name: "Kick step 2", exact: true }).click();
  await page.locator(".seqrow-name", { hasText: "Kick" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Fill each 4 steps" }).click();
  expect((await notes(page)).map((n) => n.tick).sort((a, b) => a - b)).toEqual([0, 4, 8, 12].map((s) => s * STEP));

  await page.locator(".seqrow-name", { hasText: "Kick" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Fill each 2 steps" }).click();
  expect(await notes(page)).toHaveLength(8);

  await page.locator(".pianoroll-scroller").hover({ position: { x: 5, y: 5 } });
  await page.keyboard.press("Control+z");
  expect(await notes(page)).toHaveLength(4);
});

test("Piano Roll width zoom: buttons, Ctrl+wheel around the mouse, click the readout to fit", async ({ page }) => {
  const scroller = page.locator(".pianoroll-scroller");
  const readout = page.locator(".pianoroll .pianoroll-zoom .num");
  await expect(readout).toHaveText("100%");
  await pianoRoll(page).getByRole("button", { name: "Zoom in" }).click();
  await expect(readout).toHaveText("125%");

  // The point of the loop under the mouse stays under the mouse.
  const box = (await scroller.boundingBox())!;
  const mouseX = box.x + 56 + (box.width - 56) * 0.75;
  const fraction = () =>
    scroller.evaluate((el, x) => (el.scrollLeft + x - el.getBoundingClientRect().left - 56) / (el.scrollWidth - 64), mouseX);
  const before = await fraction();
  await page.mouse.move(mouseX, box.y + 100);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -300);
  await page.keyboard.up("Control");
  await expect(readout).not.toHaveText("125%");
  expect(Math.abs((await fraction()) - before)).toBeLessThan(0.01);

  await readout.click();
  await expect(readout).toHaveText("100%");
});

const isPlaying = (page: Page) => page.getByRole("button", { name: "Pause", exact: true }).isVisible();
const position = (page: Page) => page.evaluate(() => (window as unknown as { __dawble: { position(): number | null } }).__dawble.position());

test("Space plays and stops (back to the start); Ctrl+Space pauses", async ({ page }) => {
  await page.getByRole("button", { name: "Kick step 1", exact: true }).click();
  await page.locator(".pianoroll-scroller").hover({ position: { x: 5, y: 5 } });
  await page.keyboard.press("Space");
  await expect.poll(() => isPlaying(page)).toBe(true);
  await page.waitForTimeout(400);
  await page.keyboard.press("Control+Space");
  await expect.poll(() => isPlaying(page)).toBe(false);
  expect(await position(page)).toBeGreaterThan(0); // paused: position kept
  await page.keyboard.press("Space");
  await expect.poll(() => isPlaying(page)).toBe(true);
  await page.keyboard.press("Space");
  await expect.poll(() => isPlaying(page)).toBe(false);
  expect(await position(page)).toBeNull(); // stopped: back to the start
});

test("click the Piano Roll ruler to move the playhead; Play starts from there", async ({ page }) => {
  const box = (await page.locator(".pianoroll-scroller").boundingBox())!;
  const width = await page.locator(".pianoroll-scroller").evaluate((el) => el.clientWidth);
  const px = (width - 56 - 8) / (16 * STEP);
  await page.mouse.click(box.x + 56 + 8 * STEP * px + 1, box.y + 10); // halfway: step 9
  expect(Math.round((await position(page))! / STEP)).toBe(8);
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await page.waitForTimeout(150);
  expect((await position(page))!).toBeGreaterThanOrEqual(8 * STEP);
  await page.getByRole("button", { name: "Stop", exact: true }).click();
});

test("Paint with a 1/3 step snap drags out a triplet roll in one edit", async ({ page }) => {
  await pianoRoll(page).getByRole("combobox", { name: "Snap" }).selectOption({ label: "1/3 step" });
  await page.getByRole("region", { name: "Piano Roll" }).getByRole("button", { name: /^Paint/ }).click();
  const from = await gridPoint(page, 0, 64);
  const to = await gridPoint(page, STEP * 2 - 40, 64); // inside the sixth triplet cell (400-480)
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 10 });
  await page.mouse.up();
  const ticks = (await notes(page)).map((n) => n.tick).sort((a, b) => a - b);
  expect(ticks).toEqual([0, 80, 160, 240, 320, 400]);
  expect((await notes(page)).every((n) => n.len === 80)).toBe(true);
  await page.keyboard.press("Control+z");
  expect(await notes(page)).toEqual([]);
});

test("Ctrl+C and Ctrl+V paste at the playhead; Ctrl+X cuts", async ({ page }) => {
  for (const n of [1, 2]) await page.getByRole("button", { name: `Keys step ${n}`, exact: true }).click();
  await page.locator(".pianoroll-scroller").click({ position: { x: 5, y: 40 } }); // focus the Piano Roll
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Control+c");
  const box = (await page.locator(".pianoroll-scroller").boundingBox())!;
  const width = await page.locator(".pianoroll-scroller").evaluate((el) => el.clientWidth);
  const px = (width - 56 - 8) / (16 * STEP);
  await page.mouse.click(box.x + 56 + 8 * STEP * px + 1, box.y + 10); // playhead to step 9
  await page.keyboard.press("Control+v");
  expect((await notes(page)).map((n) => n.tick).sort((a, b) => a - b)).toEqual([0, STEP, 8 * STEP, 9 * STEP]);
  await page.keyboard.press("Control+x"); // the pasted notes are selected
  expect((await notes(page)).map((n) => n.tick).sort((a, b) => a - b)).toEqual([0, STEP]);
});

test("dragging the right end of the overview bar zooms in; dragging the bar scrolls", async ({ page }) => {
  const thumb = pianoRoll(page).locator(".pianoroll-overview-thumb");
  const readout = page.locator(".pianoroll .pianoroll-zoom .num");
  const t = (await thumb.boundingBox())!;
  await page.mouse.move(t.x + t.width - 2, t.y + t.height / 2);
  await page.mouse.down();
  await page.mouse.move(t.x + t.width / 2, t.y + t.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect(readout).toHaveText(/^(19\d|20\d)%$/); // half the width: about 200%
  const scroller = page.locator(".pianoroll-scroller");
  const before = await scroller.evaluate((el) => el.scrollLeft);
  const t2 = (await thumb.boundingBox())!;
  await page.mouse.move(t2.x + t2.width / 2, t2.y + t2.height / 2);
  await page.mouse.down();
  await page.mouse.move(t2.x + t2.width / 2 + 60, t2.y + t2.height / 2, { steps: 5 });
  await page.mouse.up();
  expect(await scroller.evaluate((el) => el.scrollLeft)).toBeGreaterThan(before + 50);
});

test("dragging a note past the top of the grid scrolls up, and the note follows", async ({ page }) => {
  const scroller = page.locator(".pianoroll-scroller");
  const at = await gridPoint(page, 0, 60);
  await page.mouse.click(at.x, at.y);
  const top = await scroller.evaluate((el) => el.scrollTop);
  const box = (await scroller.boundingBox())!;
  await page.mouse.move(at.x + 2, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + 2, box.y - 30, { steps: 6 }); // past the top of the grid
  await page.waitForTimeout(1200); // held there: it keeps scrolling
  await page.mouse.up();
  expect(await scroller.evaluate((el) => el.scrollTop)).toBeLessThan(top - 100);
  const [note] = await notes(page);
  expect(note!.pitch).toBeGreaterThan(60 + 7); // moved further up than the visible area allowed
});

test("in a short Piano Roll a dragged note follows the mouse row by row; inside the grid nothing scrolls", async ({ page }) => {
  // The owner's report (28 Nov 2026): at 1280 × 720 the grid is about 80 px tall, and a note
  // dragged a few rows jumped octaves, or ran to the top while held near the edge.
  await page.setViewportSize({ width: 1280, height: 720 });
  const scroller = page.locator(".pianoroll-scroller");
  const box = (await scroller.boundingBox())!;
  const top = await scroller.evaluate((el) => el.scrollTop);
  const x = box.x + 200;
  const y = box.y + 20 + 14 * 1.5; // second row of the grid, right next to the top edge
  await page.mouse.click(x, y);
  const [placed] = await notes(page);
  await page.mouse.move(x + 3, y + 14 * 2);
  await page.mouse.click(x + 3, y + 14 * 2); // a second note two rows lower, to drag
  const lower = (await notes(page)).find((n) => n.pitch === placed!.pitch - 2)!;
  expect(lower).toBeTruthy();
  await page.mouse.move(x + 3, y + 28);
  await page.mouse.down();
  await page.mouse.move(x + 3, y + 14, { steps: 4 }); // one row up
  await page.waitForTimeout(600); // held inside the grid
  await page.mouse.up();
  expect(await scroller.evaluate((el) => el.scrollTop)).toBe(top);
  expect((await notes(page)).map((n) => n.pitch).sort()).toEqual([placed!.pitch - 1, placed!.pitch].sort());
});

test("a new note takes the length of the last note you resized (FL Studio's rule)", async ({ page }) => {
  const a = await gridPoint(page, 0, 64);
  await page.mouse.click(a.x, a.y);
  // Resize it from one step to four by dragging its right edge.
  const box = (await page.locator(".pianoroll-scroller").boundingBox())!;
  const width = await page.locator(".pianoroll-scroller").evaluate((el) => el.clientWidth);
  const px = (width - 56 - 8) / (16 * STEP);
  const edgeX = box.x + 56 + STEP * px - 2;
  await page.mouse.move(edgeX, a.y);
  await page.mouse.down();
  await page.mouse.move(box.x + 56 + 4 * STEP * px - 2, a.y, { steps: 6 });
  await page.mouse.up();
  expect((await notes(page))[0]!.len).toBe(4 * STEP);
  const b = await gridPoint(page, 8 * STEP, 67);
  await page.mouse.click(b.x, b.y);
  const added = (await notes(page)).find((n) => n.tick === 8 * STEP)!;
  expect(added.len).toBe(4 * STEP);
});

test("a new note also copies the last note's velocity", async ({ page }) => {
  const a = await gridPoint(page, 0, 64);
  await page.mouse.click(a.x, a.y);
  const first = (await notes(page))[0]!;
  await page.mouse.move(a.x + 2, a.y);
  await page.keyboard.down("Alt");
  for (let i = 0; i < 3; i++) await page.mouse.wheel(0, 100); // down: quieter
  await page.keyboard.up("Alt");
  await expect.poll(async () => (await notes(page))[0]!.vel).toBe(first.vel - 12);
  const b = await gridPoint(page, 8 * STEP, 67);
  await page.mouse.click(b.x, b.y);
  const all = await notes(page);
  expect(all, JSON.stringify(all)).toHaveLength(2);
  expect(all.find((n) => n.tick === 8 * STEP)!.vel).toBe(first.vel - 12);
});

/** Spacing (CSS px) between the grid lines actually drawn on the Piano Roll canvas. */
const drawnGap = (page: Page) =>
  page.evaluate(() => {
    const grid = document.querySelectorAll<HTMLCanvasElement>(".pianoroll-canvas")[0]!;
    const ctx = grid.getContext("2d")!;
    const dpr = devicePixelRatio;
    const row = ctx.getImageData(0, Math.round(120 * dpr), grid.width, 1).data;
    const lum = Array.from({ length: grid.width }, (_, x) => row[x * 4]! + row[x * 4 + 1]! + row[x * 4 + 2]!);
    const median = [...lum].sort((a, b) => a - b)[Math.floor(lum.length / 2)]!;
    const xs: number[] = [];
    for (let x = Math.round(60 * dpr); x < grid.width; x++) if (lum[x]! > median + 12 && !(lum[x - 1]! > median + 12)) xs.push(x / dpr);
    return xs[3]! - xs[2]!;
  });

test("the drawn grid follows every zoom step, in and out (it used to stay stale)", async ({ page }) => {
  // A fixed snap: with "Line" the lines get coarser as you zoom out, which this measure can't follow.
  await pianoRoll(page).getByRole("combobox", { name: "Snap" }).selectOption({ label: "Step" });
  const gaps: number[] = [];
  await expect.poll(() => drawnGap(page)).toBeGreaterThan(0);
  gaps.push(await drawnGap(page));
  for (let i = 0; i < 3; i++) {
    const before = gaps.at(-1)!;
    await pianoRoll(page).getByRole("button", { name: "Zoom out" }).click();
    await expect.poll(() => drawnGap(page)).toBeLessThan(before - 2);
    gaps.push(await drawnGap(page));
  }
  await page.locator(".pianoroll .pianoroll-zoom .num").click(); // fit
  await expect.poll(() => drawnGap(page)).toBeGreaterThan(gaps.at(-1)! + 2);
  const fit = await drawnGap(page);
  await pianoRoll(page).getByRole("button", { name: "Zoom in" }).click();
  await expect.poll(() => drawnGap(page)).toBeGreaterThan(fit + 2);
});

test("a Sampler channel plays its sample: the render is loud with it, silent without", async ({ page }) => {
  const peak = () =>
    page.evaluate(async () => {
      const d = (window as unknown as { __dawble: { store: { get(): { patterns: { id: string; deleted: number | null }[] } }; renderPeak(id: string): Promise<number> } }).__dawble;
      return d.renderPeak(d.store.get().patterns.find((p) => p.deleted === null)!.id);
    });
  // A 0.25 s tone at about -8.7 dBFS, dropped on the Kick row.
  const dt = await page.evaluateHandle(() => {
    const rate = 22050;
    const n = Math.round(rate / 4);
    const v = new DataView(new ArrayBuffer(44 + n * 2));
    const t = (at: number, s: string) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
    t(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); t(8, "WAVE"); t(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true);
    v.setUint16(22, 1, true); v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    t(36, "data"); v.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.round(Math.sin((i / rate) * 2 * Math.PI * 220) * 12000), true);
    const d = new DataTransfer();
    d.items.add(new File([v.buffer], "Tone.wav", { type: "audio/wav" }));
    return d;
  });
  const kickRow = page.locator(".seqrow").filter({ hasText: "Kick" });
  await kickRow.dispatchEvent("dragover", { dataTransfer: dt });
  await kickRow.dispatchEvent("drop", { dataTransfer: dt });
  await expect(page.getByRole("button", { name: "Tone", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Tone step 1", exact: true }).click();
  expect(await peak()).toBeGreaterThan(0.05);
  // Take the sample off: the Sampler has nothing to play, so the same step is silent.
  await page.evaluate(() => (window as unknown as { __dawble: { commands: { setChannelSample(ch: number, s: null): void } } }).__dawble.commands.setChannelSample(0, null));
  expect(await peak()).toBe(0);
});

test("sound browser: folders start closed and stay as you left them; drag a sound onto a channel to load it; it joins the project list", async ({ page }) => {
  const browser = page.getByRole("navigation", { name: "Browser" });
  await page.evaluate(() => {
    localStorage.removeItem("dawble:browser:folders");
    localStorage.removeItem("dawble:browser:scroll");
  });
  await page.reload();
  // Every folder closed at first.
  const kit = browser.getByRole("button", { name: /^Starter kit/ });
  await expect(kit).toHaveAttribute("aria-expanded", "false");
  await expect(browser.getByRole("button", { name: /^Project/ })).toHaveAttribute("aria-expanded", "false");
  await expect(browser.getByRole("button", { name: /^Kicks/ })).toHaveCount(0);
  // Opened ones stay open after the browser is hidden and shown, and after a reload.
  await openKit(page, "Kicks", "Claps and snares", "Hats");
  await browser.getByRole("button", { name: "Hide" }).click();
  await page.getByRole("navigation", { name: "Browser" }).getByRole("button", { name: "Browser" }).click();
  await expect(browser.getByRole("button", { name: /^Kicks/ })).toHaveAttribute("aria-expanded", "true");
  await page.reload();
  await expect(browser.getByRole("button", { name: /^Hats/ })).toHaveAttribute("aria-expanded", "true");
  await expect(browser.getByRole("button", { name: /^808s/ })).toHaveAttribute("aria-expanded", "false");
  await browser.getByRole("button", { name: /^Project/ }).click();
  await expect(browser.getByRole("region", { name: "Project samples" })).toContainText("Samples you use appear here");
  const snare = browser.getByRole("button", { name: /^Snare/ });
  await expect(snare).toBeVisible({ timeout: 5_000 });
  await snare.dragTo(page.locator(".seqrow").filter({ hasText: "Clap" }));
  await expect(page.getByRole("button", { name: "Snare", exact: true })).toBeVisible();
  await expect(browser.getByRole("region", { name: "Project samples" }).getByRole("button", { name: /Snare\.wav/ })).toBeVisible();
  // Folders: the kit is sorted into kinds; closing one hides its sounds, opening shows them again.
  const kicks = browser.getByRole("button", { name: /^Kicks/ });
  await expect(kicks).toHaveAttribute("aria-expanded", "true");
  await expect(browser.getByRole("button", { name: /^Kick punch/ })).toBeVisible();
  await kicks.click();
  await expect(kicks).toHaveAttribute("aria-expanded", "false");
  await expect(browser.getByRole("button", { name: /^Kick punch/ })).toHaveCount(0);
  // Clicking a sound plays it and draws its waveform under the list.
  await browser.getByRole("button", { name: /^Hat open/ }).click();
  await expect(browser.locator(".browser-preview canvas.browser-wave")).toBeVisible();
  // The waveform stays after the sound ends; Play plays it again; the X closes it.
  await expect(browser.getByRole("button", { name: "Play preview" })).toBeVisible({ timeout: 5_000 });
  await expect(browser.locator(".browser-preview canvas.browser-wave")).toBeVisible();
  await browser.getByRole("button", { name: "Play preview" }).click();
  await expect(browser.getByRole("button", { name: "Stop preview" })).toBeVisible();
  await browser.getByRole("button", { name: "Close preview" }).click();
  await expect(browser.locator(".browser-preview")).toHaveCount(0);
  // Search narrows every list and opens the folders with a match (Kicks too).
  await browser.getByRole("searchbox", { name: "Search sounds" }).fill("kick");
  await expect(browser.getByRole("button", { name: /^Kick punch/ })).toBeVisible();
  await browser.getByRole("searchbox", { name: "Search sounds" }).fill("hat");
  await expect(browser.getByRole("button", { name: /^Snare/ })).toHaveCount(0);
  await expect(browser.getByRole("button", { name: /^Hat closed/ })).toBeVisible();
  // Hide folds it to a strip; the strip opens it again.
  await browser.getByRole("button", { name: "Hide" }).click();
  await page.getByRole("navigation", { name: "Browser" }).getByRole("button", { name: "Browser" }).click();
  await expect(page.getByRole("searchbox", { name: "Search sounds" })).toBeVisible();
});

test("mixer: F9 shows it; a channel routed to an insert goes through it (mute it, it's silent); a reverb lengthens the export", async ({ page }) => {
  const d = () =>
    page.evaluate(async () => {
      const w = (window as unknown as { __dawble: { store: { get(): { patterns: { id: string; deleted: number | null }[]; mixer: { vol: number }[] } }; renderPeak(id: string): Promise<number>; renderWavBytes(id: string): Promise<number> } }).__dawble;
      const id = w.store.get().patterns.find((p) => p.deleted === null)!.id;
      return { peak: await w.renderPeak(id), bytes: await w.renderWavBytes(id), vol2: w.store.get().mixer[2]!.vol };
    });
  // On the last step, so a reverb's tail runs on past the loop (exports end after the last sound).
  await page.getByRole("button", { name: "Kick step 16", exact: true }).click();
  const before = await d();
  expect(before.peak).toBeGreaterThan(0.05);
  await page.keyboard.press("F9");
  const mixer = page.getByRole("region", { name: "Mixer" });
  await expect(mixer).toBeVisible();
  // Route the Kick to Insert 2 from its channel settings.
  await page.getByRole("button", { name: "Kick", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Channel settings…" }).click();
  await page.getByRole("combobox", { name: "Kick mixer track" }).selectOption({ label: "Insert 2" });
  await page.keyboard.press("Escape");
  // Muting Insert 2 (this screen only) silences the Kick; unmuting brings it back.
  await mixer.getByRole("button", { name: "Mute Insert 2" }).click();
  expect((await d()).peak).toBe(0);
  await mixer.getByRole("button", { name: "Mute Insert 2" }).click();
  expect((await d()).peak).toBeGreaterThan(0.05);
  // A fader edit is shared data.
  await mixer.getByRole("slider", { name: "Insert 2 volume" }).focus();
  await page.keyboard.press("ArrowDown");
  expect((await d()).vol2).toBe(95);
  // A reverb on Insert 2: the export gets a longer tail (its 2 s decay plus pre-delay).
  await mixer.getByRole("button", { name: "Insert 2 2", exact: true }).click();
  await expect(mixer.getByRole("button", { name: "Mute Insert 2" })).toHaveAttribute("aria-pressed", "false");
  await mixer.getByRole("combobox", { name: "Insert 2 slot 1" }).selectOption({ label: "Reverb" });
  const after = await d();
  expect(after.bytes).toBeGreaterThan(before.bytes + 44100 * 4 * 0.9);
});

for (const floating of [false, true]) {
  test(`a ${floating ? "floating" : "docked"} Mixer fader saves its value on release`, async ({ page }) => {
    await page.keyboard.press("F9");
    const mixer = page.getByRole("region", { name: "Mixer" });
    if (floating) await mixer.getByRole("button", { name: "Float", exact: true }).click();
    const fader = mixer.getByRole("slider", { name: "Insert 1 volume" });
    await fader.scrollIntoViewIfNeeded();
    const stored = () => page.evaluate(() => {
      const { store } = (window as unknown as { __dawble: { store: { get(): { mixer: { vol: number }[] } } } }).__dawble;
      return store.get().mixer[1]!.vol;
    });
    const box = (await fader.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + 48, { steps: 6 });
    await expect(fader).toHaveAttribute("aria-valuenow", "70");
    expect(await stored()).toBe(100);
    await page.mouse.up();
    await expect(fader).toHaveAttribute("aria-valuenow", "70");
    expect(await stored()).toBe(70);
    await page.keyboard.press("Control+z");
    expect(await stored()).toBe(100);
    if (!floating) {
      for (const [name, key] of [["pan", "pan"], ["stereo separation", "sep"]] as const) {
        const knob = mixer.getByRole("slider", { name: `Insert 1 ${name}` });
        const bounds = (await knob.boundingBox())!;
        const x = bounds.x + bounds.width / 2;
        const y = bounds.y + bounds.height / 2;
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x, y - 32, { steps: 4 });
        const preview = Number(await knob.getAttribute("aria-valuenow"));
        expect(preview).toBeGreaterThan(0);
        await page.mouse.up();
        const saved = await page.evaluate((key) => {
          const { store } = (window as unknown as { __dawble: { store: { get(): { mixer: { pan: number; sep: number }[] } } } }).__dawble;
          return store.get().mixer[1]![key];
        }, key);
        expect(saved).toBe(preview);
      }
    }
  });
}

test("a maximised Mixer gives the meter more height than the volume fader", async ({ page }) => {
  await page.keyboard.press("F9");
  const mixer = page.getByRole("region", { name: "Mixer" });
  await mixer.getByRole("button", { name: "Maximise", exact: true }).click();
  const height = await mixer.locator(".mixer-strip").first().evaluate((strip) => ({
    meter: strip.querySelector(".mixer-wave")!.getBoundingClientRect().height,
    fader: strip.querySelector(".fader")!.getBoundingClientRect().height,
  }));
  expect(height.meter).toBeGreaterThan(height.fader * 1.6);
});

test("mixer as FL's: the track box on a Sequencer row routes the channel; routing arrows add sends; stereo separation", async ({ page }) => {
  type Mix = { n: number; sep: number; sends: Record<number, number> };
  const state = () =>
    page.evaluate(() => {
      const s = (window as unknown as { __dawble: { store: { get(): { channels: { name: string; out: number; deleted: number | null }[]; mixer: Mix[] } } } }).__dawble.store.get();
      return { hatOut: s.channels.find((c) => c.name === "Hat" && c.deleted === null)!.out, mixer: s.mixer };
    });
  await page.keyboard.press("F9");
  const mixer = page.getByRole("region", { name: "Mixer" });
  // The Hat's box starts at "---" (Master); arrow up twice routes it to Insert 2, one edit each.
  const box = page.getByRole("spinbutton", { name: "Hat mixer track" });
  await expect(box).toHaveText("---");
  await box.focus();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await expect(box).toHaveText("2");
  expect((await state()).hatOut).toBe(2);
  // Dragging it down by 16 px is two tracks down: back to the Master.
  const at = (await box.boundingBox())!;
  await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
  await page.mouse.down();
  await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2 + 16, { steps: 4 });
  await page.mouse.up();
  expect((await state()).hatOut).toBe(0);
  await page.keyboard.press("Control+z");
  expect((await state()).hatOut).toBe(2);
  // The insert a channel goes to wears its colour and lists it in its tip.
  const strip2 = mixer.locator(".mixer-strip[data-strip='2']");
  expect(await strip2.evaluate((el) => (el as HTMLElement).style.getPropertyValue("--strip"))).toMatch(/^var\(--ch-\d+\)$/);
  expect(await mixer.locator(".mixer-strip[data-strip='3']").evaluate((el) => (el as HTMLElement).style.getPropertyValue("--strip"))).toBe("");
  // Select Insert 1: Master's arrow is lit (every insert goes there), Insert 3's arrow adds a send.
  await mixer.locator(".mixer-strip[data-strip='1'] .mixer-name").click();
  await expect(mixer.locator(".mixer-strip[data-strip='0'] .mixer-route")).toHaveAttribute("data-on");
  await expect(mixer.getByRole("button", { name: "Send Insert 1 to Insert 3" })).toHaveAttribute("aria-pressed", "false");
  await mixer.getByRole("button", { name: "Send Insert 1 to Insert 3" }).click();
  expect((await state()).mixer[1]!.sends).toEqual({ 3: 100 });
  await expect(mixer.getByRole("button", { name: "Send Insert 1 to Insert 3" })).toHaveAttribute("aria-pressed", "true");
  await mixer.getByRole("button", { name: "Send Insert 1 to Insert 3" }).click();
  expect((await state()).mixer[1]!.sends).toEqual({});
  // No arrow back to a lower insert: routing can't loop.
  await expect(mixer.getByRole("button", { name: /^Send Insert 1 to Insert 0|^Send Insert 1 to Master/ })).toHaveCount(0);
  // The level display switches between a waveform and peak meters (FL's), remembered on this browser.
  const meters = mixer.getByRole("button", { name: "Peak meters" });
  await expect(mixer.getByRole("button", { name: "Waveform" })).toHaveAttribute("aria-pressed", "true");
  await meters.click();
  await expect(meters).toHaveAttribute("aria-pressed", "true");
  await expect(mixer.locator(".mixer-wave").first()).toHaveAttribute("data-display", "meters");
  await page.reload();
  await expect(page.getByRole("region", { name: "Mixer" }).getByRole("button", { name: "Peak meters" })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("region", { name: "Mixer" }).getByRole("button", { name: "Waveform" }).click(); // test browsers keep settings: put it back
  await expect(page.getByRole("region", { name: "Mixer" }).locator(".mixer-wave").first()).toHaveAttribute("data-display", "wave");
  // Left and right are measured apart (FL's two meters): the Kick panned hard left, on Insert 1,
  // lights the left side only.
  await page.evaluate(() => (window as unknown as { __dawble: { commands: { setChannel(ch: number, p: { pan: number }): void; setChannelOut(ch: number, n: number): void } } }).__dawble.commands.setChannel(0, { pan: -100 }));
  await page.evaluate(() => (window as unknown as { __dawble: { commands: { setChannelOut(ch: number, n: number): void } } }).__dawble.commands.setChannelOut(0, 1));
  await page.getByRole("button", { name: "Kick step 1", exact: true }).click();
  await page.keyboard.press("Space");
  const sides = () => page.evaluate((): [number, number] =>
    (window as unknown as { __dawble: { levels(): [number, number][] } }).__dawble.levels()[1] ?? [0, 0],
  );
  await expect.poll(async () => (await sides())[0], { timeout: 3000, intervals: [20] }).toBeGreaterThan(0.05);
  let rightMax = 0;
  for (let i = 0; i < 40; i++) rightMax = Math.max(rightMax, (await sides())[1]);
  await page.keyboard.press("Space");
  expect(rightMax).toBeLessThan(0.01);
  // Stereo separation: a knob per strip, shared.
  await mixer.getByRole("slider", { name: "Insert 1 stereo separation" }).focus();
  await page.keyboard.press("ArrowLeft");
  expect((await state()).mixer[1]!.sep).toBeLessThan(0);
});

test("beat feel: wheel over a lit step changes its velocity (one edit); the Synth plays; swing and 16-bar patterns", async ({ page }) => {
  const notesNow = () => notes(page);
  const kick1 = page.getByRole("button", { name: "Kick step 1", exact: true });
  await kick1.click();
  await kick1.hover();
  await page.mouse.wheel(0, 100); // down: quieter, 5 a notch
  await page.mouse.wheel(0, 100);
  await expect.poll(async () => (await notesNow())[0]?.vel).toBe(90);
  await page.keyboard.press("Control+z");
  expect((await notesNow())[0]!.vel).toBe(100);
  // A Synth channel plays (the engine learns about a new channel on the next render of the page).
  type D = { store: { get(): { patterns: { id: string; deleted: number | null }[] } }; commands: { addChannel(i: string): number; setSteps(p: string, ch: number, s: { step: number; on: boolean }[]): void }; renderPeak(id: string): Promise<number> };
  await page.evaluate(() => {
    const d = (window as unknown as { __dawble: D }).__dawble;
    const p = d.store.get().patterns.find((x) => x.deleted === null)!.id;
    d.commands.setSteps(p, 0, [{ step: 0, on: false }]);
    d.commands.setSteps(p, d.commands.addChannel("synth"), [{ step: 0, on: true }]);
  });
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const d = (window as unknown as { __dawble: D }).__dawble;
        return d.renderPeak(d.store.get().patterns.find((x) => x.deleted === null)!.id);
      }),
    )
    .toBeGreaterThan(0.05);
  // Swing is shared project data, set from the Sequencer's knob.
  await page.getByRole("slider", { name: "Swing" }).focus();
  await page.keyboard.press("ArrowUp");
  await expect.poll(() => page.evaluate(() => (window as unknown as { __dawble: { store: { get(): { swing: number } } } }).__dawble.store.get().swing)).toBeGreaterThan(0);
  await page.getByRole("combobox", { name: "Pattern length" }).selectOption({ label: "16 bars" });
  await expect(page.getByRole("button", { name: "Kick step 256", exact: true })).toBeAttached();
});

test("snap to scale: with a key and the magnet on, a note drawn on C# lands on C; Fit to key moves off-key notes", async ({ page }) => {
  const roll = pianoRoll(page);
  await expect(roll.getByRole("button", { name: "Snap to scale" })).toBeDisabled();
  await roll.getByRole("combobox", { name: "Scale" }).selectOption({ label: "Major" }); // C major
  await roll.getByRole("button", { name: "Snap to scale" }).click();
  const at = await gridPoint(page, 0, 61); // C#5's row
  await page.mouse.click(at.x, at.y);
  expect((await notes(page)).map((n) => n.pitch)).toEqual([60]);
  // Magnet off: an off-key note can be drawn; Fit to key moves it into the key (one edit).
  await roll.getByRole("button", { name: "Snap to scale" }).click();
  const at2 = await gridPoint(page, 960, 66); // F#
  await page.mouse.click(at2.x, at2.y);
  await page.keyboard.press("Escape");
  expect((await notes(page)).map((n) => n.pitch).sort()).toEqual([60, 66]);
  await roll.getByRole("button", { name: "Tools" }).click();
  await page.getByRole("menuitem", { name: "Fit to key" }).click();
  expect((await notes(page)).map((n) => n.pitch).sort()).toEqual([60, 65]);
  await page.keyboard.press("Control+z");
  expect((await notes(page)).map((n) => n.pitch).sort()).toEqual([60, 66]);
});

test("icon buttons name themselves: a tooltip on hover; wide screens show important names in words", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  const mixerToggle = page.getByRole("button", { name: "Mixer", exact: true });
  await expect(mixerToggle.locator(".toolbtn-label")).toBeHidden();
  await mixerToggle.hover();
  await expect(page.getByRole("tooltip")).toHaveText("Mixer");
  await page.mouse.move(5, 500);
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  // A tool's tooltip includes its shortcut.
  await pianoRoll(page).getByRole("button", { name: "Paint" }).hover();
  await expect(page.getByRole("tooltip")).toHaveText("Paint (B)");
  // Wide screen: the name is written on the button, so no tooltip repeats it.
  await page.setViewportSize({ width: 1600, height: 860 });
  await expect(mixerToggle.locator(".toolbtn-label")).toBeVisible();
  await page.mouse.move(5, 500);
  await mixerToggle.hover();
  await page.waitForTimeout(700);
  await expect(page.getByRole("tooltip")).toHaveCount(0);
});

test("effect cards: each effect draws what it does; the EQ's curve matches Chrome's own filters", async ({ page }) => {
  // The EQ picture's maths against Web Audio's getFrequencyResponse, at boosted and cut settings.
  const values: Record<string, number> = { lowcut: 60, lowf: 150, low: 6, midf: 1800, mid: -9, q: 2.5, highf: 7000, high: 4, highcut: 15000 };
  const hz = [25, 60, 150, 400, 1000, 1800, 3000, 7000, 12000, 18000];
  const bands = eqBands((id) => values[id]!, 48000);
  const chrome = await page.evaluate(
    ({ bands, hz }) => {
      const ctx = new OfflineAudioContext(1, 1, 48000);
      return bands.map((b) => {
        const f = ctx.createBiquadFilter();
        f.type = b.type as BiquadFilterType;
        f.frequency.value = b.f;
        f.Q.value = b.q;
        f.gain.value = b.g;
        const mag = new Float32Array(hz.length);
        f.getFrequencyResponse(new Float32Array(hz), mag, new Float32Array(hz.length));
        return [...mag].map((m) => 20 * Math.log10(m));
      });
    },
    { bands, hz },
  );
  bands.forEach((b, i) => hz.forEach((f, j) => expect(Math.abs(biquadDb(b.type, b.f, b.q, b.g, f, 48000) - chrome[i]![j]!)).toBeLessThan(0.05)));
  // A card per effect, in its colour, with its picture; the picture follows a knob while it turns.
  await page.keyboard.press("F9");
  const mixer = page.getByRole("region", { name: "Mixer" });
  await mixer.locator(".mixer-strip[data-strip='1'] .mixer-name").click();
  for (const [slot, name] of [[1, "EQ"], [2, "Compressor"], [3, "Delay"], [4, "Reverb"], [5, "Saturation"], [6, "Clipper"]] as const)
    await mixer.getByRole("combobox", { name: `Insert 1 slot ${slot}` }).selectOption({ label: name });
  await expect(mixer.locator(".fxcard-display")).toHaveCount(6);
  const pixels = () =>
    mixer.locator(".fxcard-display[data-device='comp']").evaluate((c: HTMLCanvasElement) => c.toDataURL());
  const before = await pixels();
  await mixer.locator(".fxcard").filter({ has: page.locator(".fxcard-display[data-device='comp']") }).getByRole("button", { name: "Edit" }).click();
  const knob = mixer.getByRole("slider", { name: "Insert 1 Compressor threshold" });
  const box = (await knob.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - 40, { steps: 5 });
  await expect.poll(pixels).not.toBe(before); // redrawn before the knob is let go
  const preview = await knob.getAttribute("aria-valuenow");
  await page.mouse.up();
  await expect(knob).toHaveAttribute("aria-valuenow", preview!);

  // Drag on the pictures (FL's Parametric EQ 2): the EQ's middle point up and right is one edit.
  type Fx = { device: string; params: Record<string, number> } | null;
  const fx = (slot: number) =>
    page.evaluate((slot) => (window as unknown as { __dawble: { store: { get(): { mixer: { effects: Fx[] }[] } } } }).__dawble.store.get().mixer[1]!.effects[slot]!, slot);
  const eq = mixer.locator(".fxcard-display[data-device='eq']");
  const eb = (await eq.boundingBox())!;
  // The middle point sits at 1 kHz, 0 dB: x = log(1000/20)/log(1000) of the width, halfway down.
  const midX = eb.x + (Math.log(50) / Math.log(1000)) * eb.width;
  const midY = eb.y + eb.height / 2;
  await page.mouse.move(midX, midY);
  await page.mouse.down();
  await page.mouse.move(midX + eb.width * 0.15, midY - eb.height / 6, { steps: 5 }); // +6 dB, about 2.8 kHz
  await page.mouse.up();
  const after = (await fx(0))!.params;
  expect(after.mid).toBeCloseTo(6, 0);
  expect(after.midf).toBeGreaterThan(2000);
  // One undo puts both back.
  await page.keyboard.press("Control+z");
  expect((await fx(0))!.params.mid ?? 0).toBe(0);
  await page.keyboard.press("Control+y");
  // The wheel on it narrows the band; Alt+click resets it.
  const moved = (await fx(0))!.params;
  const x2 = eb.x + (Math.log(moved.midf! / 20) / Math.log(1000)) * eb.width;
  const y2 = eb.y + (0.5 - moved.mid! / 36) * eb.height;
  await page.mouse.move(x2, y2);
  await page.mouse.wheel(0, -100);
  await expect.poll(async () => (await fx(0))!.params.q).toBeGreaterThan(1);
  await page.keyboard.down("Alt");
  await page.mouse.click(x2, y2);
  await page.keyboard.up("Alt");
  await expect.poll(async () => (await fx(0))!.params.mid ?? 0).toBe(0);
  // The compressor's threshold line, dragged left by a quarter of the width: 15 dB lower.
  const comp = mixer.locator(".fxcard-display[data-device='comp']");
  const cb = (await comp.boundingBox())!;
  const t0 = (await fx(1))!.params.threshold ?? -18;
  const lineX = cb.x + ((t0 + 60) / 60) * cb.width;
  await page.mouse.move(lineX, cb.y + 10);
  await page.mouse.down();
  await page.mouse.move(lineX - cb.width / 4, cb.y + 10, { steps: 4 });
  await page.mouse.up();
  expect((await fx(1))!.params.threshold).toBeCloseTo(t0 - 15, 0);
  // While a beat plays through it, the compressor reports its input and turns the kick down.
  await page.evaluate(() => {
    const c = (window as unknown as { __dawble: { commands: { setChannelOut(ch: number, n: number): void; setEffectParams(n: number, s: number, v: Record<string, number>): void } } }).__dawble.commands;
    c.setChannelOut(0, 1);
    c.setEffectParams(1, 1, { threshold: -50, ratio: 20 });
  });
  for (const st of [1, 5, 9, 13]) await page.getByRole("button", { name: `Kick step ${st}`, exact: true }).click();
  await page.keyboard.press("Space");
  const reduction = () => page.evaluate(() => (window as unknown as { __dawble: { effectMeter(n: number, s: number): { reductionDb: number } | null } }).__dawble.effectMeter(1, 1)?.reductionDb ?? 0);
  await expect.poll(reduction, { timeout: 3000, intervals: [30] }).toBeLessThan(-3);
  await page.keyboard.press("Space");
});

test("Clipper: the kick comes out at its ceiling: 6 dB lower ceiling, half as loud", async ({ page }) => {
  const peak = () =>
    page.evaluate(async () => {
      const w = (window as unknown as { __dawble: { store: { get(): { patterns: { id: string; deleted: number | null }[] } }; renderPeak(id: string): Promise<number> } }).__dawble;
      return w.renderPeak(w.store.get().patterns.find((p) => p.deleted === null)!.id);
    });
  const set = (values: Record<string, number>) =>
    page.evaluate((values) => {
      const c = (window as unknown as { __dawble: { commands: { setChannelOut(ch: number, n: number): void; setEffect(n: number, s: number, d: string): void; setEffectParams(n: number, s: number, v: Record<string, number>): void } } }).__dawble.commands;
      c.setChannelOut(0, 1);
      c.setEffect(1, 0, "clip");
      c.setEffectParams(1, 0, values);
    }, values);
  await page.getByRole("button", { name: "Kick step 1", exact: true }).click();
  const before = await peak();
  // +12 dB in pushes the kick far past both ceilings, so both clip it hard. The master after the insert is
  // linear at these levels (its limiter only acts near full scale), so the ratio is the ceiling's.
  await set({ gain: 12, ceiling: -18, soft: 0 });
  await expect.poll(peak, { timeout: 5000 }).toBeLessThan(before * 0.9);
  const at18 = await peak();
  await set({ gain: 12, ceiling: -24, soft: 0 });
  await expect.poll(async () => (await peak()) / at18, { timeout: 5000 }).toBeCloseTo(10 ** (-6 / 20), 1);
});

test("compressor and limiter: a compressor adds no hidden loudness, compresses what passes its threshold, and nothing leaves the master above -1 dBFS", async ({ page }) => {
  type W = {
    store: { get(): { patterns: { id: string; deleted: number | null }[] } };
    renderPeak(id: string): Promise<number>;
    commands: {
      setChannel(ch: number, p: Record<string, number>): void;
      setChannelOut(ch: number, n: number): void;
      setEffect(n: number, s: number, d: string | null): void;
      setEffectParams(n: number, s: number, v: Record<string, number>): void;
    };
  };
  const peak = () =>
    page.evaluate(async () => {
      const w = (window as unknown as { __dawble: W }).__dawble;
      return w.renderPeak(w.store.get().patterns.find((p) => p.deleted === null)!.id);
    });
  const run = (f: string, args: unknown[]) =>
    page.evaluate(([f, args]) => {
      const c = (window as unknown as { __dawble: W }).__dawble.commands as unknown as Record<string, (...a: unknown[]) => void>;
      c[f as string]!(...(args as unknown[]));
    }, [f, args] as const);
  await page.getByRole("button", { name: "Kick step 1", exact: true }).click();
  await run("setChannelOut", [0, 1]);
  // Channel gain squares the fader setting. At 30%, this kick sits between the two thresholds.
  await run("setChannel", [0, { vol: 30 }]);
  await expect.poll(peak, { timeout: 5000 }).toBeLessThan(0.09);
  const quiet = await peak();
  expect(quiet).toBeGreaterThan(0.025);
  // The default compressor leaves it as it is (Chrome's own compressor raised it about 7 dB).
  await run("setEffect", [1, 0, "comp"]);
  await expect.poll(async () => (await peak()) / quiet, { timeout: 5000 }).toBeCloseTo(1, 1);
  // Past the threshold it compresses: -48 dB, 20:1, fast attack.
  await run("setEffectParams", [1, 0, { threshold: -48, ratio: 20, attack: 1 }]);
  await expect.poll(async () => (await peak()) / quiet, { timeout: 5000 }).toBeLessThan(0.5);
  // The limiter: the kick pushed far past full scale (Clipper output +12 dB) comes out at -1 dBFS.
  await run("setEffect", [1, 0, "clip"]);
  await run("setChannel", [0, { vol: 100 }]);
  await run("setEffectParams", [1, 0, { gain: 24, ceiling: 0, soft: 0, output: 12 }]);
  await expect.poll(peak, { timeout: 5000 }).toBeGreaterThan(0.85);
  expect(await peak()).toBeLessThanOrEqual(10 ** (-1 / 20) + 1e-4);
});

test("turning Swing while playing never drops a note (cancel and rebook share one boundary)", async ({ page }) => {
  for (let s = 1; s <= 16; s++) await page.getByRole("button", { name: `Kick step ${s}`, exact: true }).click();
  type Ev = { key: string; ch: number; when: number };
  const events = () => page.evaluate(() => (window as unknown as { __dawble: { scheduledEvents: Ev[] } }).__dawble.scheduledEvents.filter((e) => e.ch === 0).map((e) => e.when));
  await page.keyboard.press("Space");
  await page.waitForTimeout(300);
  const knob = page.getByRole("slider", { name: "Swing" });
  const box = (await knob.boundingBox())!;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  // About two seconds of continuous turning: each move is a new playback program.
  for (let i = 0; i < 120; i++) {
    await page.mouse.move(cx, cy - 40 + Math.abs((i % 40) - 20) * 2);
    await page.waitForTimeout(16);
  }
  await page.mouse.up();
  await page.keyboard.press("Space");
  // Every step has a kick, so between booked kicks there is at most one step plus the swing shift
  // (125 ms at 120 BPM, plus at most half a step). A dropped note would leave a gap of two steps.
  // The last few booked kicks are left out: stopping cancels what was booked ahead, and the test
  // log isn't trimmed for that, so its tail isn't what plays. The drag itself is what's checked.
  const when = [...new Set((await events()).map((w) => Math.round(w * 1000)))].sort((a, b) => a - b).slice(0, -4);
  expect(when.length).toBeGreaterThan(12);
  const gaps = when.slice(1).map((w, i) => w - when[i]!);
  if (Math.max(...gaps) >= 200) console.log("GAPAT", JSON.stringify(gaps.map((g, i) => [i, g, when[i]! - when[0]!]).filter(([, g]) => g! >= 190)), when.length);
  expect(Math.max(...gaps)).toBeLessThan(200);
});

test("adding a sample elsewhere doesn't unload the samples already in use (no silent gap)", async ({ page }) => {
  const browser = page.getByRole("navigation", { name: "Browser" });
  await openKit(page, "Claps and snares", "Hats");
  await expect(browser.getByRole("button", { name: /^Snare/ })).toBeVisible({ timeout: 5_000 });
  await browser.getByRole("button", { name: /^Snare/ }).dragTo(page.locator(".seqrow").filter({ hasText: "Clap" }));
  const snareId = async () =>
    page.evaluate(() => (window as unknown as { __dawble: { store: { get(): { channels: { name: string; sample: string | null }[] } } } }).__dawble.store.get().channels.find((c) => c.name === "Snare")?.sample ?? null);
  await expect.poll(snareId).toBeTruthy();
  const id = (await snareId())!;
  const loaded = () => page.evaluate((id) => (window as unknown as { __dawble: { samples: { get(id: string): unknown } } }).__dawble.samples.get(id) !== undefined, id);
  await expect.poll(loaded).toBe(true);
  // Watch it every animation frame while a second sample is added to another channel.
  await page.evaluate((id) => {
    const w = window as unknown as { __dawble: { samples: { get(id: string): unknown } }; __gap?: boolean };
    w.__gap = false;
    const check = () => {
      if (w.__dawble.samples.get(id) === undefined) w.__gap = true;
      requestAnimationFrame(check);
    };
    requestAnimationFrame(check);
  }, id);
  await browser.getByRole("button", { name: /^Hat open/ }).dragTo(page.locator(".seqrow").filter({ hasText: "Hat" }));
  await expect(page.getByRole("button", { name: "Hat open", exact: true })).toBeVisible();
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => (window as unknown as { __gap: boolean }).__gap)).toBe(false);
});

test("Space always plays and stops, even on a step you clicked; Enter toggles a focused step", async ({ page }) => {
  const step = page.getByRole("button", { name: "Kick step 3", exact: true });
  await step.click(); // on, and focused
  await expect(step).toHaveAttribute("data-on", "true");
  const playing = () => page.evaluate(() => (window as unknown as { __dawble: { engine: { playing: boolean } } }).__dawble.engine.playing);
  await page.keyboard.press("Space");
  await expect.poll(playing).toBe(true);
  await expect(step).toHaveAttribute("data-on", "true"); // Space didn't toggle it
  await page.keyboard.press("Space");
  await expect.poll(playing).toBe(false);
  await step.focus();
  await page.keyboard.press("Enter");
  await expect(step).not.toHaveAttribute("data-on", "true");
  expect(await playing()).toBe(false);
});

test("exports ring out (a long Keys release isn't cut) and stems add up to the mix", async ({ page }) => {
  type D = {
    store: { get(): { patterns: { id: string; deleted: number | null }[] } };
    commands: { setSteps(p: string, ch: number, s: { step: number; on: boolean }[]): void; setChannel(ch: number, v: Record<string, number>): void; setChannelParams?(ch: number, d: string, v: Record<string, number>): void };
    renderEnd(id: string): Promise<{ seconds: number; endDb: number }>;
    stemsVsMix(id: string): Promise<{ diff: number; loud: number; stems: number }>;
  };
  const id = await page.evaluate(() => (window as unknown as { __dawble: D }).__dawble.store.get().patterns.find((p) => p.deleted === null)!.id);
  // A loud beat on several channels (loud enough that the master limiter would act), and Keys on the last step.
  await page.evaluate((id) => {
    const c = (window as unknown as { __dawble: D }).__dawble.commands;
    c.setSteps(id, 0, [0, 4, 8, 12].map((step) => ({ step, on: true })));
    c.setSteps(id, 1, [4, 12].map((step) => ({ step, on: true })));
    c.setSteps(id, 2, [0, 2, 4, 6, 8, 10, 12, 14].map((step) => ({ step, on: true })));
    c.setSteps(id, 4, [{ step: 15, on: true }]);
    for (const ch of [0, 1, 2, 4]) c.setChannel(ch, { vol: 125 });
  }, id);
  const end = await page.evaluate((id) => (window as unknown as { __dawble: D }).__dawble.renderEnd(id), id);
  // One bar at 120 BPM is 2 s; the Keys note rings on past it and the file ends after it, quietly.
  expect(end.seconds).toBeGreaterThan(2.5);
  expect(end.endDb).toBeLessThan(-80);
  const stems = await page.evaluate((id) => (window as unknown as { __dawble: D }).__dawble.stemsVsMix(id), id);
  expect(stems.stems).toBe(4);
  expect(stems.loud).toBeGreaterThan(0.3);
  expect(stems.diff).toBeLessThan(1e-3);
});

test("envelopes: a cut hat keeps decaying until it's cut; a Synth with no attack still decays", async ({ page }) => {
  type D = {
    store: { get(): { patterns: { id: string; deleted: number | null }[] } };
    commands: {
      setSteps(p: string, ch: number, s: { step: number; on: boolean }[]): void;
      setChannel(ch: number, v: Record<string, number>): void;
      setChannelParams(ch: number, d: string, v: Record<string, number>): void;
      addChannel(i: string): number;
      addNote(p: string, n: { ch: number; tick: number; len: number; pitch: number }): string | null;
    };
    renderPeakIn(id: string, from: number, to: number): Promise<number>;
  };
  const id = await page.evaluate(() => (window as unknown as { __dawble: D }).__dawble.store.get().patterns.find((p) => p.deleted === null)!.id);
  // An open hat (350 ms) on step 1, Cut itself on, the next hat on step 3 (250 ms later).
  await page.evaluate((id) => {
    const c = (window as unknown as { __dawble: D }).__dawble.commands;
    c.setChannelParams(2, "hat", { decay: 350 });
    c.setChannel(2, { cut: 1 });
    c.setSteps(id, 2, [{ step: 0, on: true }, { step: 2, on: true }]);
  }, id);
  const peakIn = (a: number, b: number) => page.evaluate(({ id, a, b }) => (window as unknown as { __dawble: D }).__dawble.renderPeakIn(id, a, b), { id, a, b });
  await expect.poll(() => peakIn(0, 0.03)).toBeGreaterThan(0.01);
  const start = await peakIn(0, 0.03);
  const beforeCut = await peakIn(0.2, 0.245);
  // Decaying: well below its start just before the cut (it used to play at full level until the cut).
  expect(beforeCut / start).toBeLessThan(0.6);

  // A Synth note with attack 0, decay 50 ms and sustain 0 falls silent soon after it starts.
  const ch = await page.evaluate(() => (window as unknown as { __dawble: D }).__dawble.commands.addChannel("synth"));
  await page.evaluate(({ id, ch }) => {
    const c = (window as unknown as { __dawble: D }).__dawble.commands;
    c.setSteps(id, 2, [{ step: 0, on: false }, { step: 2, on: false }]);
    c.setChannelParams(ch, "synth", { attack: 0, decay: 50, sustain: 0 });
    c.addNote(id, { ch, tick: 0, len: 240 * 8, pitch: 60 });
  }, { id, ch });
  await expect.poll(() => peakIn(0, 0.05), { timeout: 5000 }).toBeGreaterThan(0.01);
  const synthStart = await peakIn(0, 0.05);
  const later = await peakIn(0.4, 0.9);
  expect(20 * Math.log10(Math.max(1e-9, later / synthStart))).toBeLessThan(-40);
});

test("an error while drawing shows Reload and Download backup, and stops playback", async ({ page }) => {
  await page.getByRole("button", { name: "Kick step 1", exact: true }).click();
  await page.keyboard.press("Space");
  const playing = () => page.evaluate(() => (window as unknown as { __dawble: { engine: { playing: boolean } } }).__dawble.engine.playing);
  await expect.poll(playing).toBe(true);
  await page.evaluate(() => (window as unknown as { __dawble: { crashRender(): void } }).__dawble.crashRender());
  await expect(page.getByRole("alert")).toContainText("The studio stopped because of an error");
  await expect(page.getByRole("button", { name: "Reload" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Download backup" })).toBeVisible();
  expect(await playing()).toBe(false);
  // Download backup still works from the error screen.
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download backup" }).click()]);
  expect(download.suggestedFilename()).toMatch(/\.dawble$/);
});

test("effect slots: the light switches an effect off (sound passes it by); presets set every knob; removing starts fresh", async ({ page }) => {
  type Fx = { device: string; params: Record<string, number>; off?: true } | null;
  const slot = (s: number) =>
    page.evaluate((s) => (window as unknown as { __dawble: { store: { get(): { mixer: { effects: Fx[] }[] } } } }).__dawble.store.get().mixer[1]!.effects[s]!, s);
  const peak = () =>
    page.evaluate(async () => {
      const w = (window as unknown as { __dawble: { store: { get(): { patterns: { id: string; deleted: number | null }[] } }; renderPeak(id: string): Promise<number> } }).__dawble;
      return w.renderPeak(w.store.get().patterns.find((p) => p.deleted === null)!.id);
    });
  await page.getByRole("button", { name: "Kick step 1", exact: true }).click();
  await page.evaluate(() => (window as unknown as { __dawble: { commands: { setChannelOut(ch: number, n: number): void } } }).__dawble.commands.setChannelOut(0, 1));
  await page.keyboard.press("F9");
  const mixer = page.getByRole("region", { name: "Mixer" });
  await mixer.locator(".mixer-strip[data-strip='1'] .mixer-name").click();
  await mixer.getByRole("combobox", { name: "Insert 1 slot 1" }).selectOption({ label: "Clipper" });
  // A hard clip far down: quieter. Switched off: as loud as without it.
  await mixer.getByRole("combobox", { name: "Insert 1 slot 1 preset" }).selectOption("Hard clip");
  expect(await slot(0)).toMatchObject({ device: "clip", params: { gain: 6, ceiling: -3, soft: 0 } });
  await page.evaluate(() => (window as unknown as { __dawble: { commands: { setEffectParams(n: number, s: number, v: Record<string, number>): void } } }).__dawble.commands.setEffectParams(1, 0, { ceiling: -24 }));
  await expect.poll(peak, { timeout: 5000 }).toBeLessThan(0.075); // the -24 dB ceiling is 0.063
  const on = mixer.getByRole("button", { name: "Insert 1 slot 1 on" });
  await on.click();
  await expect(on).toHaveAttribute("aria-pressed", "false");
  expect((await slot(0))!.off).toBe(true);
  await expect.poll(peak, { timeout: 5000 }).toBeGreaterThan(0.1);
  await on.click();
  await expect.poll(peak, { timeout: 5000 }).toBeLessThan(0.075); // the -24 dB ceiling is 0.063
  // Remove it; adding it again starts from its defaults.
  await mixer.getByRole("button", { name: "Remove Clipper from Insert 1 slot 1" }).click();
  expect(await slot(0)).toBeNull();
  await mixer.getByRole("combobox", { name: "Insert 1 slot 1" }).selectOption({ label: "Clipper" });
  expect(await slot(0)).toEqual({ device: "clip", params: {} });
});

test("new users get the Large UI size (controls were too small at Normal)", async ({ page }) => {
  // No size chosen yet (the tests' fixture picks Normal; an unknown value counts as none).
  await page.evaluate(() => localStorage.setItem("dawble:uiSize", "unset"));
  await page.reload();
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--ui-scale").trim())).toBe("1.15");
  await page.evaluate(() => localStorage.setItem("dawble:uiSize", "normal"));
});

test("a trimmed Sampler note fades to silence at its stop, with no click (finding 52)", async ({ page }) => {
  const dt = await page.evaluateHandle(() => {
    const rate = 22050;
    const n = Math.round(rate / 4);
    const v = new DataView(new ArrayBuffer(44 + n * 2));
    const t = (at: number, s: string) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
    t(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); t(8, "WAVE"); t(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true);
    v.setUint16(22, 1, true); v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    t(36, "data"); v.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.round(Math.sin((i / rate) * 2 * Math.PI * 220) * 30000), true);
    const d = new DataTransfer();
    d.items.add(new File([v.buffer], "Tone.wav", { type: "audio/wav" }));
    return d;
  });
  const kickRow = page.locator(".seqrow").filter({ hasText: "Kick" });
  await kickRow.dispatchEvent("dragover", { dataTransfer: dt });
  await kickRow.dispatchEvent("drop", { dataTransfer: dt });
  await expect(page.getByRole("button", { name: "Tone", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Tone step 1", exact: true }).click();
  // End at 50 %: the sample stops half-way through a loud tone.
  await page.evaluate(() => (window as unknown as { __dawble: { commands: { setChannelParams(ch: number, d: string, v: Record<string, number>): void } } }).__dawble.commands.setChannelParams(0, "sampler", { end: 50 }));
  const stop = () =>
    page.evaluate(async () => {
      const d = (window as unknown as { __dawble: { store: { get(): { patterns: { id: string; deleted: number | null }[] } }; renderStopLevel(id: string): Promise<number | null> } }).__dawble;
      return d.renderStopLevel(d.store.get().patterns.find((p) => p.deleted === null)!.id);
    });
  // Before the fix the level was still about 45 % of the tone's when the sound was cut.
  await expect.poll(stop, { timeout: 5000 }).toBeLessThan(0.02);
});

test("Sampler Gate, Reverse and Mono change what the render plays", async ({ page }) => {
  // A 1 s sample: a tone for the first half, silence after. Its pitch fits a whole number of
  // cycles in one step, so two notes a step apart add up in phase.
  const bpm = await page.evaluate(() => (window as unknown as { __dawble: { store: { get(): { bpm: number } } } }).__dawble.store.get().bpm);
  const dt = await page.evaluateHandle((bpm) => {
    const rate = 22050;
    const n = rate;
    const step = 60 / bpm / 4;
    const hz = Math.round(220 * step) / step;
    const v = new DataView(new ArrayBuffer(44 + n * 2));
    const t = (at: number, s: string) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
    t(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); t(8, "WAVE"); t(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true);
    v.setUint16(22, 1, true); v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    t(36, "data"); v.setUint32(40, n * 2, true);
    for (let i = 0; i < n / 2; i++) v.setInt16(44 + i * 2, Math.round(Math.sin((i / rate) * 2 * Math.PI * hz) * 10000), true);
    const d = new DataTransfer();
    d.items.add(new File([v.buffer], "Half.wav", { type: "audio/wav" }));
    return d;
  }, bpm);
  const kickRow = page.locator(".seqrow").filter({ hasText: "Kick" });
  await kickRow.dispatchEvent("dragover", { dataTransfer: dt });
  await kickRow.dispatchEvent("drop", { dataTransfer: dt });
  await expect(page.getByRole("button", { name: "Half", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Half step 1", exact: true }).click();
  type W = {
    store: { get(): { patterns: { id: string; deleted: number | null }[] } };
    renderPeakIn(id: string, from: number, to: number): Promise<number>;
    commands: { setChannelParams(ch: number, d: string, v: Record<string, number>): void };
  };
  const peakIn = (from: number, to: number) =>
    page.evaluate(([from, to]) => {
      const d = (window as unknown as { __dawble: W }).__dawble;
      return d.renderPeakIn(d.store.get().patterns.find((p) => p.deleted === null)!.id, from, to);
    }, [from, to] as const);
  const set = (values: Record<string, number>) =>
    page.evaluate((values) => (window as unknown as { __dawble: W }).__dawble.commands.setChannelParams(0, "sampler", values), values);

  // Gate Off (the default): the whole sample plays past the step's end.
  await expect.poll(() => peakIn(0.3, 0.45), { timeout: 5000 }).toBeGreaterThan(0.05);
  expect(await peakIn(0.6, 0.9)).toBeLessThan(0.005);
  // Gate On: the sound stops with the note (one step).
  await set({ gate: 1 });
  await expect.poll(() => peakIn(0.3, 0.45), { timeout: 5000 }).toBeLessThan(0.005);
  // Reverse: the silent half plays first, the tone after it.
  await set({ gate: 0, reverse: 1 });
  await expect.poll(() => peakIn(0.05, 0.4), { timeout: 5000 }).toBeLessThan(0.005);
  expect(await peakIn(0.6, 0.9)).toBeGreaterThan(0.05);
  await set({ reverse: 0 });

  // Two notes a step apart: Poly lets both sound (about twice as loud where they overlap);
  // Mono cuts the first when the second starts.
  await page.getByRole("button", { name: "Half step 2", exact: true }).click();
  const step = 60 / bpm / 4;
  await expect.poll(() => peakIn(0.3, 0.45), { timeout: 5000 }).toBeGreaterThan(0.05);
  const poly = await peakIn(step + 0.03, 0.45);
  await set({ voice: 1 });
  await expect.poll(() => peakIn(step + 0.03, 0.45), { timeout: 5000 }).toBeLessThan(poly * 0.65);
});

test("solo keeps the tracks a soloed track sends to: its delay bus is still heard (effects change 6)", async ({ page }) => {
  type W = {
    store: { get(): { bpm: number; patterns: { id: string; deleted: number | null }[] } };
    renderPeakIn(id: string, from: number, to: number): Promise<number>;
    commands: Record<string, (...a: unknown[]) => void>;
  };
  const run = (f: string, ...args: unknown[]) =>
    page.evaluate(([f, args]) => (window as unknown as { __dawble: W }).__dawble.commands[f as string]!(...(args as unknown[])), [f, args] as const);
  await page.getByRole("button", { name: "Kick step 1", exact: true }).click();
  // The kick goes to Insert 1, which sends to Insert 2: a delay there, all echo (a half note later).
  await run("setChannelOut", 0, 1);
  await run("setSend", 1, 2, 100);
  await run("setEffect", 2, 0, "delay");
  await run("setEffectParams", 2, 0, { time: 5, feedback: 0, mix: 100 });
  const echo = () =>
    page.evaluate(async () => {
      const w = (window as unknown as { __dawble: W }).__dawble;
      const s = w.store.get();
      const half = (2 * 60) / s.bpm; // a half note, in seconds
      return w.renderPeakIn(s.patterns.find((p) => p.deleted === null)!.id, half + 0.01, half + 0.12);
    });
  await expect.poll(echo, { timeout: 5000 }).toBeGreaterThan(0.01);
  // Solo Insert 1 (right-click its light): its delay bus on Insert 2 stays on.
  await page.keyboard.press("F9");
  const mixer = page.getByRole("region", { name: "Mixer" });
  await mixer.getByRole("button", { name: "Mute Insert 1", exact: true }).click({ button: "right" });
  await expect(mixer.getByRole("button", { name: "Mute Insert 1", exact: true })).toHaveAttribute("data-solo", "true");
  await expect.poll(echo, { timeout: 5000 }).toBeGreaterThan(0.01);
  // The measure does hear mutes: muting Insert 2 itself silences the echo.
  await mixer.getByRole("button", { name: "Mute Insert 2", exact: true }).click();
  await expect.poll(echo, { timeout: 5000 }).toBeLessThan(0.001);
});

test("a new project starts with ten channels; every new instrument sounds, and presets set its knobs", async ({ browser }) => {
  // The template (owner, 30 Nov 2026): more than keys. A browser of its own, without the
  // five-channel setting the other tests use.
  const context = await browser.newContext();
  await context.addInitScript(() => localStorage.setItem("dawble:test:fiveChannels", "0"));
  const page = await context.newPage();
  await page.goto("/device");
  await expect(page.locator(".seqrow")).toHaveCount(10);
  for (const name of ["Kick", "Snare", "Clap", "Closed hat", "Open hat", "Perc", "808", "Keys", "Pad", "Pluck"])
    await expect(page.getByRole("button", { name, exact: true })).toBeVisible();
  type W = {
    store: { get(): { patterns: { id: string; deleted: number | null; notes: { id: string }[] }[]; channels: { ch: number; instrument: string; deleted: number | null; params: Record<string, Record<string, number>> }[] } };
    commands: Record<string, (...a: unknown[]) => unknown>;
    renderPeak(id: string): Promise<number>;
  };
  const peaks = await page.evaluate(async () => {
    const w = (window as unknown as { __dawble: W }).__dawble;
    const pid = w.store.get().patterns.find((p) => p.deleted === null)!.id;
    const out: Record<string, number> = {};
    for (const inst of ["fm", "pluck", "pad", "organ", "snare", "ohat", "tom", "rim", "shaker", "crash"]) {
      w.commands.deleteNotes!(pid, w.store.get().patterns.find((p) => p.id === pid)!.notes.map((n) => n.id));
      const ch = w.commands.addChannel!(inst) as number;
      w.commands.addNote!(pid, { ch, tick: 0, len: 960, pitch: 60, vel: 110 });
      out[inst] = await w.renderPeak(pid);
      w.commands.deleteNotes!(pid, w.store.get().patterns.find((p) => p.id === pid)!.notes.map((n) => n.id));
    }
    return out;
  });
  for (const [inst, peak] of Object.entries(peaks)) expect(peak, inst).toBeGreaterThan(0.02);
  // Synth presets: picking one sets the Synth's knobs.
  const ch = await page.evaluate(() => (window as unknown as { __dawble: W }).__dawble.commands.addChannel!("synth") as number);
  await page.getByRole("button", { name: "Synth", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Channel settings…" }).click();
  await page.getByRole("combobox", { name: "Synth preset" }).selectOption("Brass");
  const params = await page.evaluate((ch) => (window as unknown as { __dawble: W }).__dawble.store.get().channels.find((c) => c.ch === ch)!.params.synth, ch);
  expect(params).toMatchObject({ attack: 45, cutoff: 900 });
  await context.close();
});

test("moving to a new address (dawble.studio): this browser's projects and keys are copied over, then the old address redirects", async ({ browser }) => {
  // Two origins on the test server stand in for dawble.pages.dev (old) and dawble.studio (new).
  const move = { oldOrigin: "http://localhost:5175", newOrigin: "http://127.0.0.1:5175" };
  const context = await browser.newContext();
  const old = await context.newPage();
  await old.goto(`${move.oldOrigin}/device`);
  await old.getByRole("button", { name: "Kick step 3", exact: true }).click();
  await old.evaluate((m) => {
    localStorage.setItem("dawble:secret:AAAAAAAAAAAA", "a-test-key-that-is-long");
    localStorage.setItem("dawble:test:move", JSON.stringify(m));
  }, move);
  // The new address knows the same pair (development reads it from storage), and has a setting of its own.
  const fresh = await context.newPage();
  await fresh.goto(`${move.newOrigin}/`);
  await fresh.evaluate((m) => {
    localStorage.setItem("dawble:test:move", JSON.stringify(m));
    localStorage.setItem("dawble:secret:AAAAAAAAAAAA", "kept-here");
  }, move);
  await fresh.close();

  // The old address now offers the move.
  await old.reload();
  const button = old.getByRole("button", { name: "Move my projects to 127.0.0.1:5175" });
  await expect(button).toBeVisible();
  const [receiver] = await Promise.all([context.waitForEvent("page"), button.click()]);
  // Done: the old tab opens the same page at the new address, and the receiving tab closes.
  await old.waitForURL(`${move.newOrigin}/device`, { timeout: 20_000 });
  await expect.poll(() => receiver.isClosed(), { timeout: 5_000 }).toBe(true);
  await expect(old.getByRole("button", { name: "Kick step 3", exact: true })).toHaveAttribute("aria-pressed", "true");
  // Nothing already here was overwritten.
  expect(await old.evaluate(() => localStorage.getItem("dawble:secret:AAAAAAAAAAAA"))).toBe("kept-here");

  // From then on, the old address goes straight to the new one.
  const again = await context.newPage();
  await again.goto(`${move.oldOrigin}/device`);
  await again.waitForURL(`${move.newOrigin}/device`);
  await context.close();
});

test("moving to a new address: a browser with nothing saved at the old one is redirected straight away", async ({ browser }) => {
  const move = { oldOrigin: "http://localhost:5175", newOrigin: "http://127.0.0.1:5175" };
  const context = await browser.newContext();
  await context.addInitScript((m) => localStorage.setItem("dawble:test:move", JSON.stringify(m)), move);
  const page = await context.newPage();
  await page.goto(`${move.oldOrigin}/p/AAAAAAAAAAAA#k=some-invite-secret`);
  // The invite link's secret (after #) comes along.
  await page.waitForURL(`${move.newOrigin}/p/AAAAAAAAAAAA#k=some-invite-secret`);
  await context.close();
});
