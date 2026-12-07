/**
 * Browser tests for the FL tools, channel settings and the Arrangement (27 Nov 2026).
 * Like studio.spec.ts: click the real UI, read results from the store via `window.__dawble`.
 */
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { readFileSync } from "node:fs";
import type { AudioClip } from "../../shared/schema";
import { readMidi, writeMidi } from "../../src/io/midi";
import { unzip } from "../../src/io/zip";

const STEP = 240;
const BAR = 3840;

interface StoredNote {
  ch: number;
  tick: number;
  len: number;
  pitch: number;
  vel: number;
  mute?: true;
}
interface Snapshot {
  patterns: { id: string; deleted: number | null; notes: { id: string; note: StoredNote }[] }[];
  channels: { ch: number; name: string; instrument: string; color: number; deleted: number | null; vol: number; pan: number; root: number; fine: number; cut: number; params: Record<string, Record<string, number>>; sample: string | null }[];
  clips: { id: string; clip: { pattern: string; track: number; tick: number; len: number } }[];
  trackNames: (string | null)[];
}
const snapshot = (page: Page) =>
  page.evaluate(() => (window as unknown as { __dawble: { store: { get(): Snapshot } } }).__dawble.store.get());
const notes = async (page: Page) => (await snapshot(page)).patterns.find((p) => p.deleted === null)!.notes.map((n) => n.note);
const clips = async (page: Page) => (await snapshot(page)).clips.map((c) => c.clip);
const pianoRoll = (page: Page) => page.getByRole("region", { name: "Piano Roll" });
const arrangement = (page: Page) => page.getByRole("region", { name: "Arrangement" });
const hintText = async (page: Page) => (await page.locator(".hintbar-hint").innerText()).replace(/\s+/g, " ").trim();

/** Screen position of a tick and pitch inside the Piano Roll grid (default zoom: the loop fits). */
async function gridPoint(page: Page, tick: number, pitch: number) {
  const scroller = page.locator(".pianoroll-scroller");
  const box = (await scroller.boundingBox())!;
  const { width, scrollTop, scrollLeft } = await scroller.evaluate((el) => ({
    width: el.clientWidth,
    scrollTop: el.scrollTop,
    scrollLeft: el.scrollLeft,
  }));
  const px = (width - 56 - 8) / (16 * STEP);
  return { x: box.x + 56 + tick * px - scrollLeft + 3, y: box.y + 20 + (127 - pitch) * 14 - scrollTop + 7 };
}

/** Screen position of a tick on a track in the Arrangement (default zoom: 48 px a bar). */
async function trackPoint(page: Page, tick: number, track: number) {
  const scroller = page.locator(".arrangement-scroller");
  const box = (await scroller.boundingBox())!;
  const { scrollTop, scrollLeft } = await scroller.evaluate((el) => ({ scrollTop: el.scrollTop, scrollLeft: el.scrollLeft }));
  return { x: box.x + 104 + (tick * 48) / BAR - scrollLeft + 2, y: box.y + 20 + track * 40 - scrollTop + 20 };
}

async function addNotes(page: Page, list: [number, number][]) {
  for (const [tick, pitch] of list) {
    const at = await gridPoint(page, tick, pitch);
    await page.mouse.click(at.x, at.y);
  }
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
  await page.goto("/device");
  await expect(page.getByRole("button", { name: "Kick step 1", exact: true })).toBeVisible();
});

test("a Sequencer step shows in the Piano Roll as a short tab at any zoom, as FL's; resizing makes it a note", async ({ page }) => {
  // Step 2, so the tab's left half isn't under the keys.
  await page.getByRole("button", { name: "Kick step 2", exact: true }).click();
  await page.getByRole("button", { name: "Kick", exact: true }).click(); // the Kick in the Piano Roll
  const at = await gridPoint(page, STEP, 60); // the kick's note: step 2, C5
  const filled = (dx: number) =>
    page.locator(".pianoroll-canvas").nth(1).evaluate((c: HTMLCanvasElement, p) => {
      const r = c.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      return c.getContext("2d")!.getImageData(Math.round((p.x - r.left) * dpr), Math.round((p.y - r.top) * dpr), 1, 1).data[3]! > 0;
    }, { x: at.x - 3 + dx, y: at.y });
  // A step is far wider than 30 px at this zoom; the tab is 7 px wide, centred on the step's line
  // (FL): filled just left and right of the line, empty 30 px along.
  expect(await filled(-2)).toBe(true);
  expect(await filled(2)).toBe(true);
  expect(await filled(30)).toBe(false);
  // Its right half (and 2 px past it) shows the resize cursor; its left half the move cursor.
  const cursor = () => page.locator(".pianoroll-scroller").evaluate((el) => (el as HTMLElement).style.cursor);
  await page.mouse.move(at.x - 3 + 5, at.y);
  await expect.poll(cursor).toBe("ew-resize");
  await page.mouse.move(at.x - 3 - 2, at.y);
  await expect.poll(cursor).toBe("move");
  // Drag its end out: an ordinary note one step longer.
  await page.mouse.move(at.x - 3 + 5, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x - 3 + 200, at.y, { steps: 6 });
  await page.mouse.up();
  const n = (await notes(page))[0]! as StoredNote & { step?: true };
  expect(n.len).toBeGreaterThan(240);
  expect(n.step).toBeUndefined();
  await expect.poll(() => filled(30)).toBe(true);
});

test("a drag is cancelled by Escape or a lost release: the notes stay put and nothing is saved", async ({ page }) => {
  await addNotes(page, [[0, 64]]);
  const undoDepth = () => page.evaluate(() => (window as unknown as { __dawble: { undo: { undoDepth: number } } }).__dawble.undo.undoDepth);
  const before = await undoDepth();
  const from = await gridPoint(page, 0, 64);
  // Pitch 66 stays inside the grid: a drag past its edge scrolls it, moving the note away from `from`.
  const to = await gridPoint(page, 4 * STEP, 66);
  // Escape mid-drag.
  await page.mouse.move(from.x + 2, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 5 });
  await page.keyboard.press("Escape");
  await page.mouse.up();
  expect((await notes(page))[0]).toMatchObject({ tick: 0, pitch: 64 });
  // The release never arrives (another window took it): the next move, with no button pressed, ends it.
  await page.mouse.move(from.x + 2, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 5 });
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await page.mouse.up();
  expect((await notes(page))[0]).toMatchObject({ tick: 0, pitch: 64 });
  expect(await undoDepth()).toBe(before);
  // A drag still works afterwards.
  await page.mouse.move(from.x + 2, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 5 });
  await page.mouse.up();
  expect((await notes(page))[0]).toMatchObject({ tick: 4 * STEP, pitch: 66 });
});

test("a selection dragged past the start stops there together, keeping its spacing", async ({ page }) => {
  await addNotes(page, [[STEP, 64], [3 * STEP, 67]]);
  await page.locator(".pianoroll").focus();
  await page.keyboard.press("Control+a");
  const from = await gridPoint(page, 3 * STEP, 67);
  const to = await gridPoint(page, 0, 67);
  await page.mouse.move(from.x + 2, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x - 40, to.y, { steps: 6 }); // three steps left (and past the start)
  await page.mouse.up();
  const ticks = (await notes(page)).map((n) => n.tick).sort((a, b) => a - b);
  expect(ticks).toEqual([0, 2 * STEP]); // moved one step, as far as the first note could go
});

test("Piano Roll arrow modifiers transpose, nudge, rotate and select time", async ({ page }) => {
  await addNotes(page, [[0, 60], [2 * STEP, 64]]);
  const values = async () => (await notes(page)).map((n) => [n.tick, n.pitch]).sort((a, b) => a[0]! - b[0]!);
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Shift+ArrowUp");
  expect(await values()).toEqual([[0, 61], [2 * STEP, 65]]);
  await page.keyboard.press("Control+ArrowDown");
  expect(await values()).toEqual([[0, 49], [2 * STEP, 53]]);
  await page.keyboard.press("ArrowUp");
  expect(await values()).toEqual([[0, 49], [2 * STEP, 53]]);
  await page.keyboard.press("Shift+ArrowRight");
  expect(await values()).toEqual([[STEP, 49], [3 * STEP, 53]]);
  await page.keyboard.press("Shift+ArrowLeft");
  await page.keyboard.press("Control+Shift+ArrowLeft");
  expect(await values()).toEqual([[STEP, 53], [BAR - STEP, 49]]);
  await page.keyboard.press("Control+Shift+ArrowRight");
  expect(await values()).toEqual([[0, 49], [2 * STEP, 53]]);
  await page.keyboard.press("Alt+ArrowRight");
  const nudged = (await values())[0]![0]!;
  expect(nudged).toBeGreaterThan(0);
  expect(nudged).toBeLessThan(STEP);
  await page.keyboard.press("Control+z");

  const start = await gridPoint(page, 0, 60);
  const end = await gridPoint(page, 2 * STEP, 60);
  const { y } = (await page.locator(".pianoroll-scroller").boundingBox())!;
  await page.mouse.move(start.x, y + 8);
  await page.keyboard.down("Control");
  await page.mouse.down();
  await page.mouse.move(end.x, y + 8, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.up("Control");
  await page.keyboard.press("Control+ArrowRight");
  expect(await values()).toEqual([[0, 49], [2 * STEP, 53]]);
  await page.keyboard.press("Shift+ArrowDown");
  expect(await values()).toEqual([[0, 49], [2 * STEP, 52]]);
});

test("steps clicked in the Sequencer show as ghosts in another channel's Piano Roll (drums too)", async ({ page }) => {
  await page.getByRole("button", { name: "Kick step 2", exact: true }).click();
  await page.getByRole("button", { name: "Keys", exact: true }).click(); // the Keys in the Piano Roll
  const at = await gridPoint(page, STEP, 60); // the kick's step: step 2, C5
  const alpha = () =>
    page.locator(".pianoroll-canvas").nth(1).evaluate((c: HTMLCanvasElement, p) => {
      const r = c.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      return c.getContext("2d")!.getImageData(Math.round((p.x - r.left) * dpr), Math.round((p.y - r.top) * dpr), 1, 1).data[3]!;
    }, { x: at.x - 3, y: at.y });
  await expect.poll(alpha).toBeGreaterThan(0);
});

test("clicking a Sequencer note preview opens its channel's Piano Roll and brings it forward", async ({ page }) => {
  const rack = page.getByRole("region", { name: "Sequencer" });
  const roll = pianoRoll(page);
  const preview = rack.locator(".seqrow").filter({ has: page.getByRole("button", { name: "Keys", exact: true }) }).locator(".notepreview");
  await roll.getByRole("combobox", { name: "Channel" }).selectOption({ label: "5 Keys (0)" });
  await addNotes(page, [[STEP, 64]]);
  await expect(preview).toBeVisible();
  await roll.getByRole("button", { name: "Close Piano Roll" }).click();
  await rack.getByRole("button", { name: "Maximise" }).click();
  await rack.getByRole("button", { name: "808", exact: true }).click();

  await preview.click();
  await expect(roll).toBeVisible({ timeout: 2_000 });
  await expect(roll.locator(".pianoroll-scroller")).toHaveAttribute("aria-label", "Piano Roll grid, Keys, 1 notes");
  await expect(roll.locator("..")).toHaveAttribute("data-active", "true");
  await expect(rack.getByRole("button", { name: "Kick step 1", exact: true })).toBeVisible();

  await roll.getByRole("button", { name: "Float" }).click();
  await page.getByRole("group", { name: "Panels" }).getByRole("button", { name: "Sequencer", exact: true }).click();
  await expect(rack.locator("..")).toHaveAttribute("data-active", "true");
  await rack.getByRole("button", { name: "Open Piano Roll for Keys" }).press("Enter");
  await expect(roll.locator("..")).toHaveAttribute("data-active", "true");
  await expect(roll.locator("..")).toHaveAttribute("data-floating", "true");
});

test("after clicking a step's tab in the Piano Roll, new notes are tabs too (they copy the last note, as FL's)", async ({ page }) => {
  await page.getByRole("button", { name: "Kick step 2", exact: true }).click();
  await page.getByRole("button", { name: "Kick", exact: true }).click(); // the Kick in the Piano Roll
  const tab = await gridPoint(page, STEP, 60);
  await page.mouse.click(tab.x - 4, tab.y); // the left half of the tab: picks it up, no move
  const empty = await gridPoint(page, 8 * STEP, 60);
  await page.mouse.click(empty.x, empty.y);
  const drawn = (await notes(page)).find((n) => n.tick === 8 * STEP) as (StoredNote & { step?: true }) | undefined;
  expect(drawn?.step).toBe(true);
});

test.describe("Piano Roll tools", () => {
  test("Delete tool (D) erases the notes you drag over, in one edit", async ({ page }) => {
    await addNotes(page, [
      [0, 64],
      [4 * STEP, 64],
      [8 * STEP, 64],
    ]);
    await page.keyboard.press("d");
    await expect(pianoRoll(page).getByRole("button", { name: /^Delete/ })).toHaveAttribute("aria-pressed", "true");
    const from = await gridPoint(page, 0, 64);
    const to = await gridPoint(page, 4 * STEP, 64);
    await page.mouse.move(from.x + 2, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x + 2, to.y, { steps: 6 });
    await page.mouse.up();
    expect((await notes(page)).map((n) => n.tick)).toEqual([8 * STEP]);
    await page.keyboard.press("Control+z");
    expect(await notes(page)).toHaveLength(3);
  });

  test("Mute tool (T) toggles mute; muted notes stay but are never booked for playback", async ({ page }) => {
    await addNotes(page, [
      [0, 64],
      [4 * STEP, 64],
    ]);
    await page.keyboard.press("t");
    const at = await gridPoint(page, 0, 64);
    await page.mouse.click(at.x + 2, at.y);
    let stored = await notes(page);
    expect(stored.map((n) => n.mute ?? false)).toEqual([true, false]);
    expect(await hintText(page)).toContain("muted");

    await page.keyboard.press("Space");
    await page.waitForTimeout(2300); // more than one loop at 120 BPM
    await page.keyboard.press("Space");
    const pitches = await page.evaluate(() =>
      (window as unknown as { __dawble: { scheduledEvents: { key: string }[] } }).__dawble.scheduledEvents.map((e) => e.key),
    );
    const ids = (await snapshot(page)).patterns[0]!.notes.map((n) => n.id);
    expect(pitches.some((k) => k.includes(`:${ids[0]}@`))).toBe(false);
    expect(pitches.some((k) => k.includes(`:${ids[1]}@`))).toBe(true);

    await page.mouse.click(at.x + 2, at.y); // unmute
    stored = await notes(page);
    expect(stored[0]).not.toHaveProperty("mute");
  });

  test("a new note is never muted, even after clicking a muted one", async ({ page }) => {
    await addNotes(page, [[0, 64]]);
    await page.keyboard.press("t");
    const at = await gridPoint(page, 0, 64);
    await page.mouse.click(at.x + 2, at.y);
    await page.keyboard.press("p");
    await page.mouse.click(at.x + 2, at.y); // touches the muted note: it becomes the template
    await addNotes(page, [[8 * STEP, 60]]);
    const added = (await notes(page)).find((n) => n.tick === 8 * STEP)!;
    expect(added).not.toHaveProperty("mute");
  });

  test("Slice tool (C) cuts the note under the pointer at the snap, and a vertical drag cuts several", async ({ page }) => {
    // Two long notes, each one bar: draw one, then lengthen with Shift+drag (sets length).
    const a = await gridPoint(page, 0, 64);
    const end = await gridPoint(page, 16 * STEP - 1, 64);
    await page.mouse.move(a.x, a.y);
    await page.keyboard.down("Shift");
    await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps: 6 });
    await page.mouse.up();
    await page.keyboard.up("Shift");
    expect((await notes(page)).map((n) => [n.tick, n.len])).toEqual([[0, 16 * STEP]]);
    await pianoRoll(page).getByRole("button", { name: /^Draw/ }).click();
    const b = await gridPoint(page, 0, 62);
    await page.mouse.click(b.x, b.y); // copies the long note's length
    expect((await notes(page)).map((n) => n.len)).toEqual([16 * STEP, 16 * STEP]);

    await page.keyboard.press("c");
    const cut = await gridPoint(page, 4 * STEP, 64);
    await page.mouse.click(cut.x - 3, cut.y); // snapped to step 5
    let stored = await notes(page);
    expect(stored.filter((n) => n.pitch === 64).map((n) => [n.tick, n.len])).toEqual([
      [0, 4 * STEP],
      [4 * STEP, 12 * STEP],
    ]);
    const top = await gridPoint(page, 8 * STEP, 64);
    const bottom = await gridPoint(page, 8 * STEP, 62);
    await page.mouse.move(top.x - 3, top.y);
    await page.mouse.down();
    await page.mouse.move(bottom.x - 3, bottom.y, { steps: 4 });
    await page.mouse.up();
    stored = await notes(page);
    expect(stored.filter((n) => n.pitch === 62).map((n) => n.tick)).toEqual([0, 8 * STEP]);
    expect(stored.filter((n) => n.pitch === 64).map((n) => n.tick)).toEqual([0, 4 * STEP, 8 * STEP]);
    await page.keyboard.press("Control+z");
    expect((await notes(page)).filter((n) => n.pitch === 62)).toHaveLength(1);
  });

  test("Ctrl+L legato runs each note to the next one's start", async ({ page }) => {
    await addNotes(page, [
      [0, 60],
      [4 * STEP, 62],
      [10 * STEP, 64],
    ]);
    await pianoRoll(page).focus();
    await page.keyboard.press("Control+a");
    await page.keyboard.press("Control+l");
    expect((await notes(page)).map((n) => n.len)).toEqual([4 * STEP, 6 * STEP, STEP]);
  });

  test("PgUp and PgDn zoom the Piano Roll", async ({ page }) => {
    const readout = page.locator(".pianoroll .pianoroll-zoom .num");
    await pianoRoll(page).focus();
    await page.keyboard.press("PageUp");
    await expect(readout).toHaveText("125%");
    await page.keyboard.press("PageDown");
    await page.keyboard.press("PageDown");
    await expect(readout).toHaveText("80%");
  });
});

test.describe("channel settings", () => {
  test("dragging a volume knob is one shared edit; double-click resets", async ({ page }) => {
    const knob = page.getByRole("slider", { name: "Kick volume" });
    const box = (await knob.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 30, { steps: 10 });
    await page.mouse.up();
    const vol = (await snapshot(page)).channels[0]!.vol;
    expect(vol).toBeLessThan(100);
    await expect(knob).toHaveAttribute("aria-valuenow", String(vol));
    await page.keyboard.press("Control+z");
    expect((await snapshot(page)).channels[0]!.vol).toBe(100);
    await page.keyboard.press("Control+Shift+z");
    await knob.dblclick();
    expect((await snapshot(page)).channels[0]!.vol).toBe(100);
  });

  test("right-click a channel: Channel settings sets pan, root note and fine tune", async ({ page }) => {
    await page.getByRole("button", { name: "808", exact: true }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Channel settings…" }).click();
    const dialog = page.getByRole("dialog", { name: "808 channel settings" });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("slider", { name: "808 pan" }).focus();
    await page.keyboard.press("Shift+ArrowLeft");
    await dialog.getByRole("combobox", { name: "808 root note" }).selectOption({ label: "C4" });
    await dialog.getByRole("slider", { name: "808 fine tune" }).focus();
    await page.keyboard.press("ArrowUp");
    expect((await snapshot(page)).channels.find((c) => c.ch === 3)).toMatchObject({ vol: 100, pan: -10, root: 48, fine: 1, cut: 0 });
    await dialog.getByRole("button", { name: "Reset" }).click();
    expect((await snapshot(page)).channels.find((c) => c.ch === 3)).toMatchObject({ vol: 100, pan: 0, root: 60, fine: 0, cut: 0 });
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  });

  test("Channel settings shows the instrument's own knobs; turning one is one edit; Reset clears it", async ({ page }) => {
    await page.getByRole("button", { name: "Kick", exact: true }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Channel settings…" }).click();
    const dialog = page.getByRole("dialog", { name: "Kick channel settings" });
    for (const name of ["Kick decay", "Kick pitch", "Kick click"]) await expect(dialog.getByRole("slider", { name })).toBeVisible();
    await expect(dialog).toContainText("420 ms");
    await dialog.getByRole("slider", { name: "Kick decay" }).focus();
    await page.keyboard.press("Shift+ArrowUp");
    const decay = (await snapshot(page)).channels.find((c) => c.ch === 0)!.params.kick?.decay;
    expect(decay).toBeGreaterThan(420);
    await page.keyboard.press("Control+z");
    expect((await snapshot(page)).channels.find((c) => c.ch === 0)!.params).toEqual({});
    await page.keyboard.press("Control+Shift+z");
    await dialog.getByRole("button", { name: "Reset" }).click();
    // Every Kick parameter is back at its default (a parameter never changed may have no stored value).
    const kick = (await snapshot(page)).channels.find((c) => c.ch === 0)!.params.kick ?? {};
    expect({ decay: kick.decay ?? 420, pitch: kick.pitch ?? 160, click: kick.click ?? 30 }).toEqual({ decay: 420, pitch: 160, click: 30 });
    await expect(dialog).toContainText("420 ms");
  });
});

test.describe("Arrangement", () => {
  test("a pattern clip shows simultaneous notes on distinct pitch rows", async ({ page }) => {
    await addNotes(page, [[0, 57], [0, 60], [0, 64]]);
    expect((await notes(page)).map((note) => note.pitch).sort()).toEqual([57, 60, 64]);
    const at = await trackPoint(page, 0, 0);
    await page.mouse.click(at.x, at.y);
    const color = (await snapshot(page)).channels.find((ch) => ch.ch === 4)!.color;
    const stripes = () => page.locator(".arrangement-canvas").first().evaluate((canvas: HTMLCanvasElement, { color, at }) => {
      const r = canvas.getBoundingClientRect();
      const scale = canvas.height / r.height;
      const rgb = document.createElement("canvas").getContext("2d")!;
      rgb.fillStyle = getComputedStyle(canvas).getPropertyValue(`--ch-${color}`).trim();
      rgb.fillRect(0, 0, 1, 1);
      const expected = rgb.getImageData(0, 0, 1, 1).data;
      const x = Math.floor((at.x - r.left - 0.5) * canvas.width / r.width);
      const y = Math.round((at.y - r.top - 7) * scale);
      const image = canvas.getContext("2d")!.getImageData(x, y, 1, Math.round(24 * scale)).data;
      let runs = 0;
      let wasNote = false;
      for (let i = 0; i < image.length; i += 4) {
        const isNote = [0, 1, 2].every((c) => Math.abs(image[i + c]! - expected[c]!) < 5);
        if (isNote && !wasNote) runs++;
        wasNote = isNote;
      }
      return runs;
    }, { color, at });
    await expect.poll(stripes).toBe(3);
  });

  test("click places the selected pattern; drag moves; drag the end resizes; right-click deletes", async ({ page }) => {
    await page.getByRole("button", { name: "Kick step 1", exact: true }).click();
    const place = await trackPoint(page, 2 * BAR, 1);
    await page.mouse.click(place.x, place.y);
    let stored = await clips(page);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ track: 1, tick: 2 * BAR, len: BAR });
    await expect(arrangement(page).locator(".panel-sub")).toHaveText("3 bars");

    // Grab the middle: the first and last 10 px of a pattern clip trim and resize it.
    const to = await trackPoint(page, 0, 0);
    await page.mouse.move(place.x + 20, place.y);
    await page.mouse.down();
    await page.mouse.move(to.x + 20, to.y, { steps: 8 });
    await page.mouse.up();
    expect((await clips(page))[0]).toMatchObject({ track: 0, tick: 0 });

    const edge = await trackPoint(page, BAR, 0);
    const longer = await trackPoint(page, 3 * BAR, 0);
    await page.mouse.move(edge.x - 4, edge.y);
    await page.mouse.down();
    await page.mouse.move(longer.x - 4, longer.y, { steps: 8 });
    await page.mouse.up();
    stored = await clips(page);
    expect(stored[0]).toMatchObject({ tick: 0, len: 3 * BAR });

    await page.mouse.click(edge.x, edge.y, { button: "right" });
    expect(await clips(page)).toEqual([]);
    await page.keyboard.press("Control+z");
    expect(await clips(page)).toHaveLength(1);
  });

  test("Song mode plays the clips; a clip longer than its pattern repeats it", async ({ page }) => {
    await page.getByRole("button", { name: "Kick step 1", exact: true }).click();
    const at = await trackPoint(page, 0, 0);
    await page.mouse.click(at.x, at.y);
    const clipId = (await snapshot(page)).clips[0]!.id;
    await page.keyboard.press("l");
    await expect(page.getByRole("button", { name: "Song", exact: true })).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Space");
    await page.waitForTimeout(2300); // a 1-bar song at 120 BPM repeats every 2 s
    await page.keyboard.press("Space");
    const keys = await page.evaluate(() =>
      (window as unknown as { __dawble: { scheduledEvents: { key: string }[] } }).__dawble.scheduledEvents.map((e) => e.key),
    );
    const fromClip = keys.filter((k) => k.includes(`${clipId}/`));
    expect(fromClip.length).toBeGreaterThanOrEqual(2); // the song came round again
    expect(new Set(keys).size).toBe(keys.length);
  });

  test("Shift+right-click a pattern clip: Play the pattern once stops the repeats; Repeat brings them back", async ({ page }) => {
    await page.getByRole("button", { name: "Kick step 1", exact: true }).click();
    const at = await trackPoint(page, 0, 0);
    await page.mouse.click(at.x, at.y);
    // Make it 2 bars long: the 1-bar pattern would play twice.
    const edge = await trackPoint(page, BAR, 0);
    const longer = await trackPoint(page, 2 * BAR, 0);
    await page.mouse.move(edge.x - 4, edge.y);
    await page.mouse.down();
    await page.mouse.move(longer.x - 4, longer.y, { steps: 8 });
    await page.mouse.up();
    const clipMenu = async () => {
      await page.mouse.move(at.x + 10, at.y);
      await page.keyboard.down("Shift");
      await page.mouse.down({ button: "right" });
      await page.mouse.up({ button: "right" });
      await page.keyboard.up("Shift");
    };
    await clipMenu();
    await page.getByRole("menuitem", { name: "Play the pattern once" }).click();
    expect((await clips(page))[0]).toMatchObject({ len: 2 * BAR, once: true });
    const bookedFromClip = async () => {
      const clipId = (await snapshot(page)).clips[0]!.id;
      return page.evaluate(
        (id) => (window as unknown as { __dawble: { songProgramKeys(): string[] } }).__dawble.songProgramKeys().filter((k) => k.includes(`${id}/`)).length,
        clipId,
      );
    };
    expect(await bookedFromClip()).toBe(1);
    await clipMenu();
    await page.getByRole("menuitem", { name: "Repeat the pattern" }).click();
    expect((await clips(page))[0]).not.toHaveProperty("once");
    expect(await bookedFromClip()).toBe(2);
  });

  test("clicking the Arrangement ruler moves the song playhead and switches to Song mode", async ({ page }) => {
    await page.getByRole("button", { name: "Kick step 1", exact: true }).click();
    const at = await trackPoint(page, 0, 0);
    await page.mouse.click(at.x, at.y);
    const half = await trackPoint(page, BAR / 2, 0);
    const box = (await page.locator(".arrangement-scroller").boundingBox())!;
    await page.mouse.click(half.x, box.y + 10);
    await expect(page.getByRole("button", { name: "Song", exact: true })).toHaveAttribute("aria-pressed", "true");
    const position = await page.evaluate(() => (window as unknown as { __dawble: { position(): number | null } }).__dawble.position());
    expect(Math.abs(position! - BAR / 2)).toBeLessThan(200);
  });

  test("Ctrl+B duplicates selected clips to the right; Delete removes them", async ({ page }) => {
    const at = await trackPoint(page, 0, 2);
    await page.mouse.click(at.x, at.y);
    await arrangement(page).focus();
    await page.keyboard.press("Control+b");
    expect((await clips(page)).map((c) => c.tick)).toEqual([0, BAR]);
    await page.keyboard.press("Delete");
    expect((await clips(page)).map((c) => c.tick)).toEqual([0]);
  });

  test("panels can be hidden and shown; the choice survives a reload", async ({ page }) => {
    // Its button raises it first if another panel is on top (as windows), then closes it.
    const button = page.getByRole("group", { name: "Panels" }).getByRole("button", { name: "Arrangement" });
    await button.click();
    await expect(page.locator(".arrangement").locator("xpath=..")).toHaveAttribute("data-active", "true");
    await button.click();
    await expect(page.locator(".arrangement")).toBeHidden();
    await page.reload();
    await expect(page.getByRole("button", { name: "Kick step 1", exact: true })).toBeVisible();
    await expect(page.locator(".arrangement")).toBeHidden();
    await page.getByRole("group", { name: "Panels" }).getByRole("button", { name: "Arrangement" }).click();
    await expect(page.locator(".arrangement")).toBeVisible();
  });
});

test.describe("Arrangement follow-ups", () => {
  test("Ctrl+C then Ctrl+V pastes just after the copied clips; Ctrl+X cuts", async ({ page }) => {
    const at = await trackPoint(page, 0, 1);
    await page.mouse.click(at.x, at.y);
    await arrangement(page).focus();
    await page.keyboard.press("Control+c");
    await page.keyboard.press("Control+v");
    expect((await clips(page)).map((c) => [c.tick, c.track])).toEqual([
      [0, 1],
      [BAR, 1],
    ]);
    await page.keyboard.press("Control+x"); // the pasted clip is selected
    expect((await clips(page)).map((c) => c.tick)).toEqual([0]);
  });

  test("double-click a track name to rename it; an empty name goes back to Track N", async ({ page }) => {
    const box = (await page.locator(".arrangement-scroller").boundingBox())!;
    await page.mouse.dblclick(box.x + 60, box.y + 20 + 40 + 20); // track 2's name
    const field = page.getByRole("textbox", { name: "Name of track 2" });
    await field.fill("Drums");
    await field.press("Enter");
    expect((await snapshot(page)).trackNames[1]).toBe("Drums");
    await page.keyboard.press("Control+z");
    expect((await snapshot(page)).trackNames[1]).toBeNull();
  });

  test("in Song mode the Piano Roll playhead follows the song while it plays this pattern", async ({ page }) => {
    const at = await trackPoint(page, BAR, 0); // the pattern's clip starts at bar 2
    await page.mouse.click(at.x, at.y);
    const box = (await page.locator(".arrangement-scroller").boundingBox())!;
    const inClip = await trackPoint(page, BAR + BAR / 4, 0);
    await page.mouse.click(inClip.x, box.y + 10); // song playhead at bar 2, beat 2
    await expect(page.locator(".pianoroll-playhead")).toBeVisible();
    const outside = await trackPoint(page, BAR / 4, 0);
    await page.mouse.click(outside.x, box.y + 10); // bar 1: no clip of this pattern there
    await expect(page.locator(".pianoroll-playhead")).toBeHidden();
  });
});

test("panels act like windows: a click anywhere brings one to the top; its button raises it first, then closes it", async ({ page }) => {
  const slotOf = (name: string) => page.getByRole("region", { name }).locator("xpath=..");
  const z = (name: string) => slotOf(name).evaluate((el) => Number(getComputedStyle(el).zIndex));
  // Float the Mixer: it opens on top, over the docked panels.
  await page.keyboard.press("F9");
  await page.getByRole("region", { name: "Mixer" }).getByRole("button", { name: "Float" }).click();
  await expect(slotOf("Mixer")).toHaveAttribute("data-active", "true");
  expect(await z("Mixer")).toBeGreaterThan(await z("Sequencer"));
  // A click inside the docked Sequencer (not on a button) brings it above the floating Mixer.
  await page.getByRole("region", { name: "Sequencer" }).locator(".panel-head h2").click();
  expect(await z("Sequencer")).toBeGreaterThan(await z("Mixer"));
  await expect(slotOf("Sequencer")).toHaveAttribute("data-active", "true");
  await expect(slotOf("Mixer")).not.toHaveAttribute("data-active", "true");
  // The Mixer's top-bar button: it's open but behind, so the first click raises it; the next closes it.
  const mixerButton = page.getByRole("button", { name: "Mixer", exact: true });
  await mixerButton.click();
  expect(await z("Mixer")).toBeGreaterThan(await z("Sequencer"));
  await expect(page.getByRole("region", { name: "Mixer" })).toBeVisible();
  await mixerButton.click();
  await expect(page.getByRole("region", { name: "Mixer" })).toBeHidden();
  // A menu from a lower panel shows above the panels under it.
  await page.getByRole("button", { name: "Kick", exact: true }).click({ button: "right" });
  const item = page.getByRole("menuitem", { name: "Channel settings…" });
  await expect(item).toBeVisible();
  const box = (await item.boundingBox())!;
  const hit = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest("[role=menu]") !== null, { x: box.x + box.width / 2, y: box.y + box.height / 2 });
  expect(hit).toBe(true);
  await page.keyboard.press("Escape");
  // Put the Mixer back as it was: docked, shown again later by tests that want it.
  await page.keyboard.press("F9");
  await page.getByRole("region", { name: "Mixer" }).getByRole("button", { name: "Dock" }).click();
  await page.keyboard.press("F9");
});

test.describe("floating panels", () => {
  test("Float makes a window you drag and resize; it stays after a reload; Dock puts it back; zoom is kept", async ({ page }) => {
    await pianoRoll(page).focus();
    await page.keyboard.press("PageUp");
    const readout = page.locator(".pianoroll .pianoroll-zoom .num");
    await expect(readout).toHaveText("125%");
    await pianoRoll(page).getByRole("button", { name: "Float" }).click();
    const slot = page.locator(".studio-slot[data-floating]");
    await expect(slot).toHaveCount(1);
    await expect(readout).toHaveText("125%"); // same panel, not rebuilt

    const before = (await slot.boundingBox())!;
    const title = pianoRoll(page).locator(".panel-head h2");
    const t = (await title.boundingBox())!;
    await page.mouse.move(t.x + 5, t.y + t.height / 2);
    await page.mouse.down();
    await page.mouse.move(t.x - 95, t.y + t.height / 2 + 50, { steps: 6 });
    await page.mouse.up();
    let after = (await slot.boundingBox())!;
    expect(Math.round(after.x - before.x)).toBe(-100);
    expect(Math.round(after.y - before.y)).toBe(50);

    const corner = (await slot.locator(".float-edge-se").boundingBox())!;
    await page.mouse.move(corner.x + 5, corner.y + 5);
    await page.mouse.down();
    await page.mouse.move(corner.x - 95, corner.y - 55, { steps: 6 });
    await page.mouse.up();
    after = (await slot.boundingBox())!;
    expect(Math.round(after.width)).toBe(Math.round(before.width) - 100);
    expect(Math.round(after.height)).toBe(Math.round(before.height) - 60);

    await page.reload();
    await expect(page.getByRole("button", { name: "Kick step 1", exact: true })).toBeVisible();
    const reloaded = (await page.locator(".studio-slot[data-floating]").boundingBox())!;
    expect([reloaded.x, reloaded.y, reloaded.width, reloaded.height].map(Math.round)).toEqual(
      [after.x, after.y, after.width, after.height].map(Math.round),
    );
    await pianoRoll(page).getByRole("button", { name: "Dock" }).click();
    await expect(page.locator(".studio-slot[data-floating]")).toHaveCount(0);
  });

  test("floating panels can move past the edges and can be dragged back after reload", async ({ page }) => {
    const roll = pianoRoll(page);
    const slot = roll.locator("..");
    const viewport = page.viewportSize()!;
    const workspace = (await page.locator(".studio-main").boundingBox())!;
    await roll.getByRole("button", { name: "Float" }).click();
    const original = (await slot.boundingBox())!;
    const titlePoint = (fromRight = false) => roll.locator(".panel-head").evaluate((head, fromRight) => {
      const rect = head.getBoundingClientRect();
      const left = Math.max(5, Math.ceil(rect.left) + 8);
      const right = Math.min(window.innerWidth - 5, Math.floor(rect.right) - 8);
      const top = Math.max(Math.ceil(rect.top) + 3, Math.ceil(document.querySelector(".studio-main")!.getBoundingClientRect().top) + 2);
      const bottom = Math.min(window.innerHeight, Math.floor(rect.bottom) - 3, top + 20);
      for (let y = top; y <= bottom; y += 4) {
        for (let dx = 0; dx <= right - left; dx += 4) {
          const x = fromRight ? right - dx : left + dx;
          const hit = document.elementFromPoint(x, y);
          if (hit?.closest(".panel-head") === head && !hit.closest("button, select, input, label, a, [role=slider], [role=group]")) return { x, y };
        }
      }
      throw new Error("No visible draggable title bar");
    }, fromRight);
    const drag = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(to.x, to.y, { steps: 8 });
      await page.mouse.up();
    };

    const rightGrab = await titlePoint();
    await drag(rightGrab, { x: viewport.width - 2, y: rightGrab.y });
    const right = (await slot.boundingBox())!;
    expect(right.x + right.width).toBeGreaterThan(viewport.width + 100);

    const leftGrab = await titlePoint(true);
    await drag(leftGrab, { x: 2, y: leftGrab.y });
    expect((await slot.boundingBox())!.x).toBeLessThan(0);

    const topGrab = await titlePoint();
    await drag(topGrab, { x: topGrab.x, y: 3 });
    expect((await slot.boundingBox())!.y).toBeLessThan(workspace.y);

    const bottomGrab = await titlePoint();
    await drag(bottomGrab, { x: bottomGrab.x, y: viewport.height - 2 });
    const bottom = (await slot.boundingBox())!;
    expect(bottom.y + bottom.height).toBeGreaterThan(viewport.height + 100);
    await page.reload();
    await expect(slot).toHaveAttribute("data-floating", "true");
    await expect.poll(() => slot.boundingBox()).toEqual(bottom);

    const visibleGrab = await titlePoint();
    await drag(visibleGrab, { x: visibleGrab.x + original.x - bottom.x, y: visibleGrab.y + original.y - bottom.y });
    await expect.poll(() => slot.boundingBox()).toEqual(original);
    await roll.getByRole("button", { name: "Dock" }).click();
    await expect(slot).not.toHaveAttribute("data-floating", "true");
  });
});

test.describe("Piano Roll rows and scale", () => {
  test("Scale and Key set the shared key; Taller rows grows the grid and is remembered", async ({ page }) => {
    const scale = pianoRoll(page).getByRole("combobox", { name: "Scale" });
    await scale.selectOption({ label: "Minor" });
    await pianoRoll(page).getByRole("combobox", { name: "Key" }).selectOption({ label: "A" });
    expect(((await snapshot(page)) as unknown as { key: unknown }).key).toEqual({ root: 9, scale: "minor" });
    await page.keyboard.press("Control+z");
    expect(((await snapshot(page)) as unknown as { key: unknown }).key).toEqual({ root: 0, scale: "minor" });

    const spacer = page.locator(".pianoroll-scroller > div");
    const before = (await spacer.boundingBox())!.height;
    await pianoRoll(page).getByRole("button", { name: "Taller rows" }).click();
    await pianoRoll(page).getByRole("button", { name: "Taller rows" }).click();
    const after = (await spacer.boundingBox())!.height;
    expect(after).toBeGreaterThan(before + 128 * 2 - 1); // at least 2 px more on each of 128 rows
    await page.reload();
    await expect(page.getByRole("button", { name: "Kick step 1", exact: true })).toBeVisible();
    expect((await page.locator(".pianoroll-scroller > div").boundingBox())!.height).toBe(after);
  });
});

test("the X closes a panel, docked or floating, the last one too (as in FL); its top-bar button opens it again", async ({ page }) => {
  const panels = page.getByRole("group", { name: "Panels" });
  await page.getByRole("button", { name: "Close Arrangement" }).click();
  await expect(page.locator(".arrangement")).toBeHidden();
  await pianoRoll(page).getByRole("button", { name: "Float" }).click();
  await page.getByRole("button", { name: "Close Piano Roll" }).click();
  await expect(page.locator(".pianoroll")).toBeHidden();
  await page.getByRole("button", { name: "Close Sequencer" }).click(); // the last one on screen
  await expect(page.locator(".sequencer")).toBeHidden();
  await page.reload(); // stays closed
  await expect(page.locator(".studio-editors")).toBeVisible();
  await expect(page.locator(".sequencer")).toBeHidden();
  await panels.getByRole("button", { name: "Sequencer" }).click();
  await expect(page.getByRole("button", { name: "Kick step 1", exact: true })).toBeVisible();
  await panels.getByRole("button", { name: "Piano Roll" }).click();
  await expect(page.locator(".studio-slot[data-floating] .pianoroll")).toBeVisible(); // reopens where it was, floating
  await pianoRoll(page).getByRole("button", { name: "Dock" }).click(); // tests share a browser profile
  await panels.getByRole("button", { name: "Arrangement" }).click();
  await expect(page.locator(".arrangement")).toBeVisible();
});

test("a floating window maximises to fill the editor area and restores to where it was; double-clicking its title does the same", async ({ page }) => {
  const roll = pianoRoll(page);
  const slot = roll.locator("xpath=..");
  await roll.getByRole("button", { name: "Float" }).click();
  await expect(slot).toHaveAttribute("data-floating", "true");
  const before = (await slot.boundingBox())!;
  const area = (await page.locator(".studio-editors").boundingBox())!;
  await roll.getByRole("button", { name: "Maximise" }).click();
  await expect(slot).toHaveAttribute("data-maximised", "true");
  const big = (await slot.boundingBox())!;
  expect(Math.abs(big.x - area.x) + Math.abs(big.y - area.y) + Math.abs(big.width - area.width) + Math.abs(big.height - area.height)).toBeLessThan(4);
  await roll.getByRole("button", { name: "Restore" }).click();
  await expect(slot).not.toHaveAttribute("data-maximised", "true");
  expect(await slot.boundingBox()).toEqual(before);
  // Double-click on the title bar: maximise, then restore.
  const title = roll.locator(".panel-head h2");
  await title.dblclick();
  await expect(slot).toHaveAttribute("data-maximised", "true");
  await title.dblclick();
  await expect(slot).not.toHaveAttribute("data-maximised", "true");
  expect(await slot.boundingBox()).toEqual(before);
  // Still floating; Dock puts it back (tests share a browser profile).
  await roll.getByRole("button", { name: "Dock" }).click();
  await expect(slot).not.toHaveAttribute("data-floating", "true");
});

test("the pattern list is on the right and folds into a strip; the choice survives a reload", async ({ page }) => {
  const list = page.getByRole("navigation", { name: "Patterns" });
  const editors = (await page.locator(".studio-editors").boundingBox())!;
  expect((await list.boundingBox())!.x).toBeGreaterThan(editors.x + editors.width - 2);
  await list.getByRole("button", { name: "Hide" }).click();
  await expect(page.locator(".patternpanel-strip")).toBeVisible();
  await expect(page.locator(".patternitem-name")).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("button", { name: "Kick step 1", exact: true })).toBeVisible();
  await expect(page.locator(".patternpanel-strip")).toBeVisible();
  await page.locator(".patternpanel-strip button").click();
  await expect(page.locator(".patternitem-name")).toHaveText(["Pattern 1"]);
});

test("Cut itself is a channel setting: on, the 808's long note is cut where the next one starts", async ({ page }) => {
  await page.evaluate((step) => {
    const { commands, store } = (window as unknown as { __dawble: {
      commands: import("../../shared/commands").Commands;
      store: { get(): import("../../shared/doc").ProjectSnapshot };
    } }).__dawble;
    commands.addNotes(store.get().patterns[0]!.id, [
      { ch: 3, pitch: 48, tick: 0, len: 2 * step, vel: 100 },
      { ch: 3, pitch: 55, tick: step, len: step, vel: 100 },
    ]);
  }, STEP);
  await page.getByRole("button", { name: "808", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Channel settings…" }).click();
  await page.getByRole("checkbox", { name: "808 cut itself" }).check();
  expect((await snapshot(page)).channels[3]!.cut).toBe(1);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Space");
  await expect.poll(() => page.evaluate(() => {
    const { scheduledEvents } = (window as unknown as { __dawble: { scheduledEvents: { ch: number; pitch: number }[] } }).__dawble;
    return scheduledEvents.filter(({ ch }) => ch === 3).slice(0, 2).map(({ pitch }) => pitch);
  })).toEqual([48, 55]);
  await page.keyboard.press("Space");
  await page.keyboard.press("Control+z");
  expect((await snapshot(page)).channels[3]!.cut).toBe(0);
});

test("Cut itself stops the previous 808 and pitched sampler note within 10 ms", async ({ page }) => {
  const measurements = await page.evaluate(async () => {
    const renderPath = "/src/audio/render.ts";
    const programPath = "/src/audio/program.ts";
    const { renderProgram } = await import(renderPath) as typeof import("../../src/audio/render");
    const { patternProgram } = await import(programPath) as typeof import("../../src/audio/program");
    const { store } = (window as unknown as { __dawble: { store: { get(): import("../../shared/doc").ProjectSnapshot } } }).__dawble;
    const project = store.get();
    const channel = project.channels.find((c) => c.ch === 3)!;
    const pattern = project.patterns[0]!;
    const sample = new AudioBuffer({ length: 48000, sampleRate: 48000 });
    const data = sample.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = 0.7 * Math.sin(i * 2 * Math.PI * 110 / 48000);
    const a = { id: "a", note: { ch: 3, pitch: 48, tick: 0, len: 960, vel: 100 } };
    const b = { id: "b", note: { ch: 3, pitch: 60, tick: 480, len: 960, vel: 100 } };
    return Promise.all((["bass", "sampler", "glide"] as const).map(async (instrument) => {
      const glide = instrument === "glide";
      const render = async (notes: typeof pattern.notes, cut: 0 | 1) => {
        const channelInfo = {
          ...channel, instrument: glide ? "bass" : instrument, sample: "sound", cut,
          params: glide ? { bass: { glide: 80 } } : channel.params,
        } as const;
        const program = patternProgram({ ...pattern, notes });
        const audio = await renderProgram(program, 120, () => channelInfo, () => 1, () => sample, undefined, false, true);
        return audio.getChannelData(0).slice(Math.ceil(0.260 * audio.sampleRate), Math.floor(0.275 * audio.sampleRate));
      };
      const [both, second, first] = await Promise.all([
        render([a, b], glide ? 0 : 1), glide ? render([a, b], 1) : render([b], 1), render([a], 1),
      ]);
      const previous = first.reduce((peak, x) => Math.max(peak, Math.abs(x)), 0);
      const leak = both.reduce((peak, x, i) => Math.max(peak, Math.abs(x - second[i]!)), 0);
      return { instrument, previous, leak };
    }));
  });
  for (const { instrument, previous, leak } of measurements) {
    expect(previous, instrument).toBeGreaterThan(0.05);
    expect(leak / previous, instrument).toBeLessThan(0.02);
  }
});

test("cancelling a scheduled 808 leaves the current note sounding", async ({ page }) => {
  const peak = await page.evaluate(async () => {
    const bookingPath = "/src/audio/booking.ts";
    const mixerPath = "/src/audio/mixer.ts";
    const { bookNote } = await import(bookingPath) as typeof import("../../src/audio/booking");
    const { Mixer } = await import(mixerPath) as typeof import("../../src/audio/mixer");
    const { store } = (window as unknown as { __dawble: { store: { get(): import("../../shared/doc").ProjectSnapshot } } }).__dawble;
    const ctx = new OfflineAudioContext(2, 24000, 48000);
    const voices: import("../../src/audio/devices").VoiceHandle[] = [];
    const channel = { ...store.get().channels.find((c) => c.ch === 3)!, cut: 1 } as const;
    const booking = { mixer: new Mixer(ctx, { stems: true }), channel: () => channel, muteGain: () => 1, sample: () => null, sounding: () => voices };
    const note = { ch: 3, pitch: 48, tick: 0, len: 960, vel: 100 };
    voices.push(bookNote(booking, note, 0, 0.45)!);
    const pending = bookNote(booking, { ...note, pitch: 60 }, 0.25, 0.1)!;
    const beforeStart = ctx.suspend(0.18);
    const rendered = ctx.startRendering();
    await beforeStart;
    pending.cancel();
    await ctx.resume();
    return (await rendered).getChannelData(0).slice(14400, 16800).reduce((max, value) => Math.max(max, Math.abs(value)), 0);
  });
  expect(peak).toBeGreaterThan(0.05);
});

test("the Piano Roll's play button plays its pattern; pressed again it pauses (FL Studio)", async ({ page }) => {
  await page.getByRole("button", { name: "Kick step 1", exact: true }).click();
  await page.keyboard.press("l"); // Song mode: the button still plays this pattern
  await pianoRoll(page).getByRole("button", { name: "Play pattern" }).click();
  await expect(page.getByRole("button", { name: "Pattern", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(pianoRoll(page).getByRole("button", { name: "Pause pattern" })).toBeVisible();
  await page.waitForTimeout(500);
  await pianoRoll(page).getByRole("button", { name: "Pause pattern" }).click();
  const transport = await page.evaluate(() => (window as unknown as { __dawble: { engine: { transport: { state: string } } } }).__dawble.engine.transport.state);
  expect(transport).toBe("paused");
  const position = await page.evaluate(() => (window as unknown as { __dawble: { position(): number | null } }).__dawble.position());
  expect(position).toBeGreaterThan(0);
});

test("placing a note while playing is silent; while stopped you hear it", async ({ page }) => {
  await page.evaluate(() => {
    const w = window as unknown as { __dawble: { engine: { audition: (...a: unknown[]) => unknown } }; __previews: number };
    const engine = w.__dawble.engine;
    const original = engine.audition.bind(engine);
    w.__previews = 0;
    engine.audition = (...a: unknown[]) => {
      w.__previews++;
      return original(...a);
    };
  });
  const previews = () => page.evaluate(() => (window as unknown as { __previews: number }).__previews);
  const a = await gridPoint(page, 0, 64);
  await page.mouse.click(a.x, a.y);
  expect(await previews()).toBe(1);
  await page.keyboard.press("Space");
  await page.waitForTimeout(200);
  const b = await gridPoint(page, 8 * STEP, 67);
  await page.mouse.click(b.x, b.y);
  expect(await previews()).toBe(1);
  expect((await notes(page)).map((n) => n.pitch)).toEqual([64, 67]);
  await page.keyboard.press("Space");
});


test.describe("channels", () => {
  const live = async (page: Page) => (await snapshot(page)).channels.filter((c) => c.deleted === null);

  test("Add channel: pick an instrument; it gets a row, plays its steps, and opens in the Piano Roll", async ({ page }) => {
    await page.getByRole("button", { name: "Add channel" }).click();
    await page.getByRole("menuitem", { name: "Keys" }).click();
    const added = (await live(page)).at(-1)!;
    expect(added).toMatchObject({ name: "Keys", instrument: "keys", color: 5 });
    expect((await live(page)).length).toBe(6);
    await expect(page.locator(".seqrow-name")).toHaveCount(6);
    await expect(pianoRoll(page).getByRole("combobox", { name: "Channel" })).toHaveValue(String(added.ch));
    // Its steps play.
    await page.locator(".seqrow").nth(5).getByRole("button", { name: "Keys step 1", exact: true }).click();
    await page.keyboard.press("Space");
    await page.waitForTimeout(400);
    await page.keyboard.press("Space");
    const chs = await page.evaluate(() => (window as unknown as { __dawble: { scheduledEvents: { ch: number }[] } }).__dawble.scheduledEvents.map((e) => e.ch));
    expect(chs).toContain(added.ch);
  });

  test("rename (double-click), move down, delete with Restore; settings change colour and instrument", async ({ page }) => {
    await page.getByRole("button", { name: "Kick", exact: true }).dblclick();
    await page.getByRole("textbox", { name: "Name of Kick" }).fill("Boom");
    await page.keyboard.press("Enter");
    expect((await live(page))[0]!.name).toBe("Boom");

    await page.getByRole("button", { name: "Boom", exact: true }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Move down" }).click();
    expect((await live(page)).map((c) => c.ch).slice(0, 2)).toEqual([1, 0]);

    await page.getByRole("button", { name: "Boom", exact: true }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Channel settings…" }).click();
    await page.getByRole("radio", { name: "Colour 8" }).click();
    await page.getByRole("combobox", { name: "Boom instrument" }).selectOption({ label: "Clap" });
    expect((await live(page)).find((c) => c.ch === 0)).toMatchObject({ color: 7, instrument: "clap" });
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: "Boom", exact: true }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Delete channel" }).click();
    await expect(page.getByRole("button", { name: "Boom", exact: true })).toHaveCount(0);
    await expect(page.locator(".hintbar")).toContainText("Deleted Boom");
    await page.getByRole("button", { name: "Restore" }).click();
    await expect(page.getByRole("button", { name: "Boom", exact: true })).toBeVisible();
  });
});


test("the Sequencer has the same Play button: plays the pattern, pressed again pauses", async ({ page }) => {
  await page.getByRole("button", { name: "Kick step 1", exact: true }).click();
  const seq = page.getByRole("region", { name: "Sequencer" });
  await seq.getByRole("button", { name: "Play pattern" }).click();
  await expect(seq.getByRole("button", { name: "Pause pattern" })).toBeVisible();
  await page.waitForTimeout(300);
  await seq.getByRole("button", { name: "Pause pattern" }).click();
  const state = await page.evaluate(() => (window as unknown as { __dawble: { engine: { transport: { state: string } } } }).__dawble.engine.transport.state);
  expect(state).toBe("paused");
});


test("Full screen fills the screen and leaves again", async ({ page }) => {
  const button = page.getByRole("button", { name: "Full screen" });
  await button.click();
  await expect.poll(() => page.evaluate(() => document.fullscreenElement !== null)).toBe(true);
  await expect(button).toHaveAttribute("aria-pressed", "true");
  await button.click();
  await expect.poll(() => page.evaluate(() => document.fullscreenElement === null)).toBe(true);
  await expect(button).toHaveAttribute("aria-pressed", "false");
});

function waveformFile(page: Page, kind: "tone" | "noise" = "tone") {
  return page.evaluateHandle((kind) => {
    const rate = 22050;
    const n = rate; // one second of a 220 Hz tone
    const v = new DataView(new ArrayBuffer(44 + n * 2));
    const t = (at: number, s: string) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
    t(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); t(8, "WAVE"); t(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true);
    v.setUint16(22, 1, true); v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    t(36, "data"); v.setUint32(40, n * 2, true);
    let seed = 113;
    for (let i = 0; i < n; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const amplitude = kind === "noise" ? (seed / 0xffffffff * 2 - 1) * 32767 : Math.sin((i / rate) * 2 * Math.PI * 220) * 12000;
      v.setInt16(44 + i * 2, Math.round(amplitude), true);
    }
    const d = new DataTransfer();
    d.items.add(new File([v.buffer], kind === "noise" ? "Noise.wav" : "Pad.wav", { type: "audio/wav" }));
    return d;
  }, kind);
}

test("a loud audio clip shows waveform detail between its centre and edge", async ({ page }) => {
  const scroller = page.locator(".arrangement-scroller");
  const centres: { x: number; y: number }[] = [];
  for (const [track, kind] of (["noise", "tone"] as const).entries()) {
    const start = await trackPoint(page, BAR, track);
    const at = { clientX: start.x, clientY: start.y };
    const dt = await waveformFile(page, kind);
    await scroller.dispatchEvent("dragover", { dataTransfer: dt, ...at });
    await scroller.dispatchEvent("drop", { dataTransfer: dt, ...at });
    await expect.poll(async () => (await snapshot(page)).clips.length).toBe(track + 1);
    // The waveform's centre line: the clip is drawn 1 px into the 40 px track and 37 px tall; its
    // body starts below the 15 px title strip, so its middle is 27 px down the track.
    centres.push({ x: start.x + 8, y: start.y + 7 });
  }
  const canvas = page.locator(".arrangement-canvas");
  const waveform = (at: { x: number; y: number }) => canvas.evaluate((el: HTMLCanvasElement, at) => {
    const rect = el.getBoundingClientRect();
    const scale = el.width / rect.width;
    const data = el.getContext("2d")!.getImageData(
      Math.floor((at.x - rect.left) * scale), Math.floor((at.y - rect.top - 8) * scale),
      1, Math.ceil(17 * scale),
    ).data;
    return Array.from({ length: data.length / 4 }, (_, i) => data[i * 4]!);
  }, at);
  await expect.poll(async () => new Set(await waveform(centres[0]!)).size).toBeGreaterThanOrEqual(3);
  for (const at of centres) {
    const levels = await waveform(at);
    expect(levels[Math.floor(levels.length / 2)]! - levels[0]!).toBeGreaterThan(40);
    expect(levels[0]).toBe(levels.at(-1));
  }
});

test("Stretch grips catch both edges of an audio clip without placing a pattern", async ({ page }) => {
  const scroller = page.locator(".arrangement-scroller");
  const dt = await waveformFile(page);
  const start = await trackPoint(page, BAR, 1);
  const at = { clientX: start.x, clientY: start.y };
  await scroller.dispatchEvent("dragover", { dataTransfer: dt, ...at });
  await scroller.dispatchEvent("drop", { dataTransfer: dt, ...at });
  await expect.poll(async () => (await snapshot(page)).clips.length).toBe(1);
  const [original] = (await snapshot(page)).clips;
  expect(original!.clip).toMatchObject({ tick: BAR, len: BAR / 2 });
  const toggle = arrangement(page).getByRole("button", { name: "Stretch", exact: true });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  const left = start.x - 2;
  const right = left + 24;
  for (const { x, y, dx, tick } of [
    { x: right + 3, y: start.y, dx: 24, tick: BAR },
    { x: left - 3, y: start.y, dx: -24, tick: BAR / 2 },
    { x: right - 7, y: start.y - 14, dx: 24, tick: BAR },
    { x: left + 7, y: start.y - 14, dx: -24, tick: BAR / 2 },
  ]) {
    await page.mouse.move(x, y);
    await page.keyboard.down("Alt");
    await page.mouse.down();
    await page.mouse.move(x + dx, y, { steps: 4 });
    await page.mouse.up();
    await page.keyboard.up("Alt");
    const { clips } = await snapshot(page);
    expect(clips).toHaveLength(1);
    expect(clips[0]).toMatchObject({ id: original!.id, clip: { tick, len: BAR, speed: 0.5, offset: 0 } });
    await page.keyboard.press("Control+z");
    expect((await snapshot(page)).clips).toEqual([original]);
  }
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(toggle).not.toBeFocused();
});

test("a clicked Arrangement audio clip can be placed repeatedly, then a pattern can be picked again", async ({ page }) => {
  await arrangement(page).getByRole("button", { name: "Maximise" }).click();
  const clickTrack = async (tick: number, track: number) => {
    const { x, y } = await trackPoint(page, tick, track);
    await page.mouse.click(x, y);
  };
  await clickTrack(0, 0);
  const scroller = page.locator(".arrangement-scroller");
  const drop = await trackPoint(page, 0, 1);
  await scroller.dispatchEvent("drop", { dataTransfer: await waveformFile(page), clientX: drop.x, clientY: drop.y });
  await expect.poll(async () => (await clips(page)).length).toBe(2);

  const cut = await trackPoint(page, 960, 1);
  await page.keyboard.down("Shift");
  await page.keyboard.down("Alt");
  await page.mouse.click(cut.x - 2, cut.y, { button: "right" });
  await page.keyboard.up("Alt");
  await page.keyboard.up("Shift");
  await page.getByRole("menuitem", { name: "Cut here" }).click();
  const audioOnTrack = async (track: number) => (await clips(page)).find((clip) => clip.track === track && "sample" in clip) as AudioClip | undefined;
  const slice = (await clips(page)).find((clip) => clip.track === 1 && clip.tick === 960) as unknown as AudioClip;
  expect(slice).toMatchObject({ channel: expect.any(Number), len: 960, offset: 500 });

  await clickTrack(1200, 1);
  await clickTrack(BAR, 2);
  await clickTrack(2 * BAR, 3);
  expect(await audioOnTrack(2)).toMatchObject({ sample: slice.sample, channel: slice.channel, tick: BAR, len: 960, offset: 500 });
  expect(await audioOnTrack(3)).toMatchObject({ sample: slice.sample, channel: slice.channel, tick: 2 * BAR });
  await page.keyboard.press("Control+z");
  expect(await audioOnTrack(3)).toBeUndefined();
  await clickTrack(2 * BAR, 3);
  expect(await audioOnTrack(3)).toMatchObject({ sample: slice.sample, channel: slice.channel });

  await clickTrack(1200, 1);
  await page.mouse.click(cut.x + 3, cut.y, { button: "right" });
  await clickTrack(2 * BAR, 4);
  expect(await audioOnTrack(4)).toMatchObject({ sample: slice.sample, channel: slice.channel, offset: 500 });

  await clickTrack(STEP * 2, 0);
  await clickTrack(BAR, 0);
  const pattern = (await clips(page)).find((clip) => clip.track === 0 && clip.tick === 0)!.pattern;
  expect((await clips(page)).find((clip) => clip.track === 0 && clip.tick === BAR)?.pattern).toBe(pattern);

  await clickTrack(BAR + STEP, 2);
  await page.locator(".patternitem-name").getByText("Pattern 1", { exact: true }).click();
  await clickTrack(2 * BAR, 0);
  expect((await clips(page)).find((clip) => clip.track === 0 && clip.tick === 2 * BAR)?.pattern).toBe(pattern);
});

test("audio clips: a file dropped on a track becomes a clip that plays in the song; cut it in two from the menu", async ({ page }) => {
  const scroller = page.locator(".arrangement-scroller");
  const box = (await scroller.boundingBox())!;
  const dt = await waveformFile(page);
  // Drop on track 2, at the start (inside the first beat: the default "Line" snap is beats at this zoom).
  const at = { clientX: box.x + 108, clientY: box.y + 20 + 40 * 1 + 20 };
  await scroller.dispatchEvent("dragover", { dataTransfer: dt, ...at });
  await scroller.dispatchEvent("drop", { dataTransfer: dt, ...at });
  await expect.poll(async () => (await snapshot(page)).clips.length).toBe(1);
  const placed = (await snapshot(page)).clips[0]!.clip as unknown as { sample: string; track: number; tick: number; len: number; offset: number };
  // One second at 120 BPM is 1920 ticks.
  expect(placed).toMatchObject({ track: 1, tick: 0, len: 1920, offset: 0 });
  const songPeak = () => page.evaluate(() => (window as unknown as { __dawble: { renderSongPeak(): Promise<number> } }).__dawble.renderSongPeak());
  expect(await songPeak()).toBeGreaterThan(0.05);
  // Shift+right-click: Cut here splits it; both halves are clips of the same file.
  const v = await scroller.evaluate((el) => ({ left: el.scrollLeft }));
  // The clip starts right after the 104 px track header; 48 px per bar at the default zoom.
  const cutX = box.x + 104 + (48 / 3840) * 960 - v.left;
  await page.mouse.move(cutX, box.y + 20 + 40 + 25);
  await page.keyboard.down("Shift");
  await page.keyboard.down("Alt"); // no snap: cut exactly here
  await page.mouse.down({ button: "right" });
  await page.mouse.up({ button: "right" });
  await page.keyboard.up("Alt");
  await page.keyboard.up("Shift");
  await page.getByRole("menuitem", { name: "Cut here" }).click();
  const halves = (await snapshot(page)).clips.map((c) => c.clip as unknown as { tick: number; len: number; offset: number });
  expect(halves.map((c) => [c.tick, c.len])).toEqual([[0, 960], [960, 960]]);
  expect(halves[1]!.offset).toBe(500);
  await page.keyboard.press("Control+z");
  expect((await snapshot(page)).clips).toHaveLength(1);
  // Shift+drag the right edge out by the clip's own width (Alt: no snap): it stretches to twice
  // the length, so it plays at half speed. With the Stretch toggle on, a plain drag back restores it.
  const clipNow = async () => (await snapshot(page)).clips[0]!.clip as unknown as { len: number; speed?: number };
  const edgeY = box.y + 20 + 40 + 25;
  const end = box.x + 104 + 24 - v.left; // 1920 ticks = 24 px at 48 px a bar
  await page.mouse.move(end - 2, edgeY);
  await page.keyboard.down("Shift");
  await page.keyboard.down("Alt");
  await page.mouse.down();
  await page.mouse.move(end + 22, edgeY, { steps: 6 });
  await page.mouse.up();
  await page.keyboard.up("Alt");
  await page.keyboard.up("Shift");
  const stretched = await clipNow();
  expect(stretched.len).toBeGreaterThan(3600);
  expect(stretched.speed).toBeCloseTo(0.5, 1);
  await arrangement(page).getByRole("button", { name: "Stretch" }).click();
  await page.mouse.move(box.x + 104 + 48 - v.left - 2, edgeY);
  await page.keyboard.down("Alt");
  await page.mouse.down();
  await page.mouse.move(box.x + 104 + 48 - v.left - 2 - 24, edgeY, { steps: 6 }); // back by the same 24 px
  await page.mouse.up();
  await page.keyboard.up("Alt");
  expect((await clipNow()).speed ?? 1).toBeCloseTo(1, 1);
  await arrangement(page).getByRole("button", { name: "Stretch" }).click();
  // Playback that starts inside the clip joins it there, as in FL (no waiting for its start).
  await page.mouse.click(box.x + 104 + 18 - v.left, box.y + 10); // the ruler, 3/4 into the clip: Song mode
  await page.keyboard.press("Space");
  await expect
    // Within 0.4 s: the clip's next start from the beginning is 1.25 s away, so only joining passes.
    .poll(() => page.evaluate(() => (window as unknown as { __dawble: { scheduledEvents: { key: string }[] } }).__dawble.scheduledEvents.some((e) => e.key.includes(":a:"))), { timeout: 400, intervals: [50] })
    .toBe(true);
  await page.keyboard.press("Space");
});

test.describe("in and out", () => {
  const exportItem = async (page: Page, item: string, settings?: { format?: string; rate?: string }) => {
    await page.getByRole("button", { name: "Export", exact: true }).click();
    const downloading = page.waitForEvent("download");
    await page.getByRole("menuitem", { name: item }).click();
    // WAV and stems ask for the format first (finding 24).
    if (item === "Export WAV" || item === "Export stems") {
      const dialog = page.getByRole("dialog", { name: item });
      if (settings?.format) await dialog.getByRole("combobox", { name: "Format" }).selectOption({ label: settings.format });
      if (settings?.rate) await dialog.getByRole("combobox", { name: "Sample rate" }).selectOption({ label: settings.rate });
      await dialog.getByRole("button", { name: "Export", exact: true }).click();
    }
    const download = await downloading;
    return { name: download.suggestedFilename(), bytes: new Uint8Array(readFileSync((await download.path())!)) };
  };

  test("Export WAV asks for the format: 24-bit at 48 kHz writes exactly that; 16-bit is dithered (finding 24)", async ({ page }) => {
    await page.getByRole("button", { name: "Kick step 1", exact: true }).click();
    const wav = await exportItem(page, "Export WAV", { format: "WAV 24-bit", rate: "48 kHz" });
    const v = new DataView(wav.bytes.buffer, wav.bytes.byteOffset, wav.bytes.byteLength);
    expect(v.getUint16(20, true)).toBe(1); // integer PCM
    expect(v.getUint32(24, true)).toBe(48000);
    expect(v.getUint16(34, true)).toBe(24);
    const float = await exportItem(page, "Export WAV", { format: "WAV 32-bit float", rate: "44.1 kHz" });
    const f = new DataView(float.bytes.buffer, float.bytes.byteOffset, float.bytes.byteLength);
    expect([f.getUint16(20, true), f.getUint32(24, true), f.getUint16(34, true)]).toEqual([3, 44100, 32]);
    // Back to the default for the other tests (the choice is remembered).
    await exportItem(page, "Export WAV", { format: "WAV 16-bit (dithered)" });
  });

  test("MIDI export has a named track per channel with its notes; stems are one WAV per channel", async ({ page }) => {
    for (const step of [1, 5]) await page.getByRole("button", { name: `Kick step ${step}`, exact: true }).click();
    await page.getByRole("button", { name: "Hat step 3", exact: true }).click();
    const midi = await exportItem(page, "Export MIDI");
    expect(midi.name).toBe("Pattern 1.mid");
    const file = readMidi(midi.bytes);
    expect(file.ppq).toBe(960);
    expect(file.tracks.map((t) => [t.name, t.notes.map((n) => n.tick)])).toEqual([
      ["Kick", [0, 960]],
      ["Hat", [480]],
    ]);
    const stems = await exportItem(page, "Export stems");
    expect(stems.name).toBe("Pattern 1 stems.zip");
    expect(unzip(stems.bytes).map((e) => e.name)).toEqual(["01 Kick.wav", "02 Hat.wav"]);
  });

  test("Import MIDI: each track becomes a channel with its notes", async ({ page }) => {
    const file = writeMidi([{ name: "Chords", notes: [{ tick: 0, len: 1920, pitch: 60, vel: 80 }, { tick: 0, len: 1920, pitch: 64, vel: 80 }] }], 120);
    await page.getByRole("button", { name: "Export", exact: true }).click();
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByRole("menuitem", { name: "Import MIDI" }).click()]);
    await chooser.setFiles({ name: "chords.mid", mimeType: "audio/midi", buffer: Buffer.from(file) });
    await expect(page.getByRole("button", { name: "Chords", exact: true })).toBeVisible();
    const ch = (await snapshot(page)).channels.find((c) => c.name === "Chords")!;
    expect((await notes(page)).filter((n) => n.ch === ch.ch).map((n) => n.pitch)).toEqual([60, 64]);
  });

  test("a project file (.dawble) opens as a new shared project with the same music and its samples; Ctrl+S saves one", async ({ page }) => {
    await page.getByRole("button", { name: "Rename project" }).click();
    const name = page.getByRole("textbox", { name: "Project name" });
    await name.fill("Night Session");
    await name.press("Enter");
    await expect(page).toHaveTitle("Night Session · DAWble");
    await page.getByRole("button", { name: "Kick step 1", exact: true }).click();
    // A sample from the starter kit on the Clap row.
    await openKit(page, "Claps and snares");
    await page.getByRole("navigation", { name: "Browser" }).getByRole("button", { name: /^Snare/ }).dragTo(page.locator(".seqrow").filter({ hasText: "Clap" }));
    await expect(page.getByRole("button", { name: "Snare", exact: true })).toBeVisible();
    const backup = await exportItem(page, "Save project file");
    expect(backup.name).toBe("Night Session.dawble");
    // Ctrl+S saves the same file (FL's save), not the browser's page.
    const [saved] = await Promise.all([page.waitForEvent("download"), page.keyboard.press("Control+s")]);
    expect(saved.suggestedFilename()).toMatch(/\.dawble$/);
    expect(unzip(backup.bytes).map((e) => e.name.replace(/[0-9a-f]{64}/, "<id>"))).toEqual(["project.dawble", "project.json", "samples/<id>.wav"]);
    await page.goto("/");
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByRole("button", { name: "Open project file" }).click()]);
    await chooser.setFiles({ name: "beat.dawble", mimeType: "application/octet-stream", buffer: Buffer.from(backup.bytes) });
    await page.waitForURL(/\/p\//);
    // A shared project asks for your name first (a test name, not a real person's).
    await page.getByRole("textbox", { name: "Name" }).fill("Tester");
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByRole("button", { name: "Snare", exact: true })).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole("button", { name: "Kick step 1", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("button", { name: "Rename project" })).toContainText("Night Session");
    // Its sample reached the new room.
    const id = (await snapshot(page)).channels.find((c) => c.name === "Snare")!.sample!;
    await expect
      .poll(() => page.evaluate((id) => (window as unknown as { __dawble: { samples: { status(id: string): string } } }).__dawble.samples.status(id), id), { timeout: 10_000 })
      .toBe("local");
    await page.goto("/");
    await expect(page.getByRole("link", { name: /Night Session/ })).toBeVisible();
  });
});

test("automation: right-click the Master fader → Create automation clip; the song follows its curve (0 = silent)", async ({ page }) => {
  // A kick on every beat, placed in the song.
  for (const step of [1, 5, 9, 13]) await page.getByRole("button", { name: `Kick step ${step}`, exact: true }).click();
  const place = await trackPoint(page, 0, 0);
  await page.mouse.click(place.x, place.y);
  await page.keyboard.press("F9");
  await page.getByRole("region", { name: "Mixer" }).getByRole("slider", { name: "Master volume" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Create automation clip" }).click();
  const auto = await expect.poll(async () => (await snapshot(page)).clips.find((c) => "auto" in c.clip)).toBeTruthy().then(async () => (await snapshot(page)).clips.find((c) => "auto" in c.clip)!);
  expect(auto.clip).toMatchObject({ auto: "mix:0:vol", track: 1, tick: 0 });
  const songPeak = () => page.evaluate(() => (window as unknown as { __dawble: { renderSongPeak(): Promise<number> } }).__dawble.renderSongPeak());
  // The curve at 0 all the way: the master fader is down for the whole song.
  await page.evaluate((id) => (window as unknown as { __dawble: { commands: { updateClips(c: unknown[]): void } } }).__dawble.commands.updateClips([{ id, patch: { points: [{ t: 0, v: 0 }] } }]), auto.id);
  expect(await songPeak()).toBeLessThan(0.001);
  // At 80 % (the fader's 100 %): heard again.
  await page.evaluate((id) => (window as unknown as { __dawble: { commands: { updateClips(c: unknown[]): void } } }).__dawble.commands.updateClips([{ id, patch: { points: [{ t: 0, v: 0.8 }] } }]), auto.id);
  expect(await songPeak()).toBeGreaterThan(0.05);
});

test("Arrangement tools: their keys act when the Arrangement has focus; Paint, Mute, Slice, Delete and Slip", async ({ page }) => {
  const arr = arrangement(page);
  await page.getByRole("button", { name: "Kick step 1", exact: true }).click();
  const at = await trackPoint(page, 0, 0);
  await page.mouse.click(at.x, at.y); // Draw: one clip, and the Arrangement has focus
  await page.keyboard.press("b");
  await expect(arr.getByRole("button", { name: "Paint" })).toHaveAttribute("aria-pressed", "true");
  // The Piano Roll keeps its own tool.
  await expect(pianoRoll(page).getByRole("button", { name: "Draw" })).toHaveAttribute("aria-pressed", "true");
  // Paint: drag right over three and a half bars: four copies side by side.
  const from = await trackPoint(page, 0, 1);
  const to = await trackPoint(page, 3.5 * BAR, 1);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
  expect((await clips(page)).filter((c) => c.track === 1).map((c) => c.tick).sort((a, b) => a - b)).toEqual([0, BAR, 2 * BAR, 3 * BAR]);
  // Mute: a click mutes the clip under it.
  await page.keyboard.press("t");
  const second = await trackPoint(page, BAR, 1);
  await page.mouse.click(second.x + 10, second.y);
  expect((await clips(page)).find((c) => c.track === 1 && c.tick === BAR)).toMatchObject({ mute: true });
  // Delete: a click deletes.
  await page.keyboard.press("d");
  const third = await trackPoint(page, 2 * BAR, 1);
  await page.mouse.click(third.x + 10, third.y);
  expect((await clips(page)).filter((c) => c.track === 1)).toHaveLength(3);
  // Slice: a click half-way through the first clip cuts it there; the right half starts half-way into the pattern.
  await page.keyboard.press("c");
  const half = await trackPoint(page, BAR / 2, 0);
  await page.mouse.click(half.x - 2, half.y);
  const track0 = () => clips(page).then((list) => list.filter((c) => c.track === 0).sort((a, b) => a.tick - b.tick));
  expect(await track0()).toEqual([
    expect.objectContaining({ tick: 0, len: BAR / 2 }),
    expect.objectContaining({ tick: BAR / 2, len: BAR / 2, start: BAR / 2 }),
  ]);
  // Slip: dragging the right half one beat left slides its pattern; the clip stays put.
  await page.keyboard.press("s");
  const right = await trackPoint(page, BAR * 0.75, 0);
  await page.mouse.move(right.x, right.y);
  await page.mouse.down();
  await page.mouse.move(right.x - 12, right.y, { steps: 4 });
  await page.mouse.up();
  expect((await track0())[1]).toMatchObject({ tick: BAR / 2, len: BAR / 2, start: BAR / 2 + BAR / 4 });
  // Back to Draw for the next tests (the tool is kept per page only).
  await page.keyboard.press("p");
  await expect(arr.getByRole("button", { name: "Draw" })).toHaveAttribute("aria-pressed", "true");
});

test("pattern clips: trim from the left; Shift+drag copies; Shift+C, Shift+I and Shift+arrows; Make unique; drag a pattern from the list", async ({ page }) => {
  await page.getByRole("button", { name: "Kick step 1", exact: true }).click();
  const at = await trackPoint(page, 0, 0);
  await page.mouse.click(at.x, at.y);
  // The left edge trims: the clip starts one beat in.
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + 12, at.y, { steps: 4 });
  await page.mouse.up();
  expect(await clips(page)).toEqual([expect.objectContaining({ tick: BAR / 4, len: (3 * BAR) / 4, start: BAR / 4 })]);
  // Shift+drag copies it two tracks down; the original stays.
  const body = await trackPoint(page, BAR / 2, 0);
  const target = await trackPoint(page, BAR / 2, 2);
  await page.mouse.move(body.x, body.y);
  await page.keyboard.down("Shift");
  await page.mouse.down();
  await page.mouse.move(target.x, target.y, { steps: 6 });
  await page.mouse.up();
  await page.keyboard.up("Shift");
  expect((await clips(page)).map((c) => c.track).sort()).toEqual([0, 2]);
  // Click the original, Shift+C selects every clip of its pattern, Shift+Right moves both a beat.
  await page.mouse.click(body.x, body.y);
  await page.keyboard.press("Shift+C");
  await page.keyboard.press("Shift+ArrowRight");
  expect((await clips(page)).map((c) => c.tick)).toEqual([BAR / 2, BAR / 2]);
  await page.keyboard.press("Shift+ArrowDown");
  expect((await clips(page)).map((c) => c.track).sort()).toEqual([1, 3]);
  // Shift+I inverts: nothing is selected now, so Shift+Right moves nothing.
  await page.keyboard.press("Shift+I");
  await page.keyboard.press("Shift+ArrowRight");
  expect((await clips(page)).map((c) => c.tick)).toEqual([BAR / 2, BAR / 2]);
  // Make unique: the clip on track 1 gets its own copy of the pattern.
  const one = await trackPoint(page, BAR * 0.75, 1);
  await page.mouse.move(one.x, one.y);
  await page.keyboard.down("Shift");
  await page.mouse.down({ button: "right" });
  await page.mouse.up({ button: "right" });
  await page.keyboard.up("Shift");
  await page.getByRole("menuitem", { name: "Make unique" }).click();
  const snap = await snapshot(page);
  expect(snap.patterns.filter((p) => p.deleted === null)).toHaveLength(2);
  expect(new Set(snap.clips.map((c) => c.clip.pattern)).size).toBe(2);
  // A pattern dragged from the pattern list onto track 5 at bar 3.
  await expect(page.locator(".patternitem-main").first()).toHaveAttribute("draggable", "true");
  const drop = await trackPoint(page, 2 * BAR, 5);
  // The list item puts the pattern's id on the drag; dropping it on a track places a clip there.
  const first = snap.patterns.find((p) => p.deleted === null)!.id;
  const dt = await page.evaluateHandle((id) => {
    const d = new DataTransfer();
    d.setData("application/x-dawble-pattern", id);
    return d;
  }, first);
  const scroller = page.locator(".arrangement-scroller");
  await scroller.dispatchEvent("dragover", { dataTransfer: dt, clientX: drop.x + 2, clientY: drop.y });
  await scroller.dispatchEvent("drop", { dataTransfer: dt, clientX: drop.x + 2, clientY: drop.y });
  await expect.poll(async () => (await clips(page)).find((c) => c.track === 5)).toMatchObject({ tick: 2 * BAR, len: BAR });
});

/** Back to the default row height (test browsers keep it), so gridPoint's 14 px rows are right. */
async function defaultRows(page: Page) {
  await page.evaluate(() => localStorage.removeItem("dawble:pianoroll:rowHeight"));
  await page.reload();
  await expect(page.getByRole("button", { name: "Kick step 1", exact: true })).toBeVisible();
}

test("note sounds: fine pitch and a slide note change the 808's pitch; porta glides into a note; note pan moves it left", async ({ page }) => {
  type W = {
    store: { get(): { bpm: number; patterns: { id: string; deleted: number | null; notes: { id: string; note: { ch: number } }[] }[] } };
    commands: Record<string, (...a: unknown[]) => unknown>;
    renderHz(id: string, from: number, to: number): Promise<number>;
    renderPeakLR(id: string, from: number, to: number): Promise<[number, number]>;
  };
  const run = (f: string, ...args: unknown[]) =>
    page.evaluate(([f, args]) => {
      const d = (window as unknown as { __dawble: W }).__dawble;
      return d.commands[f as string]!(...(args as unknown[]));
    }, [f, args] as const);
  const pid = await page.evaluate(() => (window as unknown as { __dawble: W }).__dawble.store.get().patterns.find((p) => p.deleted === null)!.id);
  const bpm = await page.evaluate(() => (window as unknown as { __dawble: W }).__dawble.store.get().bpm);
  const sec = (ticks: number) => (ticks * 60) / (bpm * 960);
  const hz = (from: number, to: number) => page.evaluate(([pid, from, to]) => (window as unknown as { __dawble: W }).__dawble.renderHz(pid, from, to), [pid, from, to] as const);
  const noteIds = () => page.evaluate(() => (window as unknown as { __dawble: W }).__dawble.store.get().patterns.find((p) => p.deleted === null)!.notes.map((n) => n.id));
  // A long 808 note on C5: the 808 plays C2 (65.4 Hz) there.
  await run("setChannelParams", 3, "bass", { decay: 4000 });
  const id = (await run("addNote", pid, { ch: 3, tick: 0, len: 3840, pitch: 60, vel: 100 })) as string;
  expect(Math.abs((await hz(sec(480), sec(2400))) - 65.4)).toBeLessThan(4);
  // Fine pitch +1200 cents: an octave up.
  await run("updateNotes", pid, [{ id, patch: { fine: 1200 } }]);
  expect(Math.abs((await hz(sec(480), sec(2400))) - 130.8)).toBeLessThan(6);
  await run("updateNotes", pid, [{ id, patch: { fine: 0 } }]);
  // A slide note an octave up at beat 2: the sounding note bends there, without a new attack.
  await run("addNote", pid, { ch: 3, tick: 960, len: 240, pitch: 72, vel: 100, slide: true });
  expect(Math.abs((await hz(sec(240), sec(900))) - 65.4)).toBeLessThan(4);
  expect(Math.abs((await hz(sec(1440), sec(3000))) - 130.8)).toBeLessThan(6);
  // Porta: a second note glides up from the first instead of starting with the 808's pitch drop.
  await run("deleteNotes", pid, await noteIds());
  await run("addNote", pid, { ch: 3, tick: 0, len: 1080, pitch: 60, vel: 100 });
  const second = (await run("addNote", pid, { ch: 3, tick: 960, len: 960, pitch: 72, vel: 100 })) as string;
  const plain = await hz(sec(960), sec(960) + 0.06);
  await run("updateNotes", pid, [{ id: second, patch: { porta: true } }]);
  const glided = await hz(sec(960), sec(960) + 0.06);
  expect(glided).toBeLessThan(plain * 0.75);
  // Note pan: a kick panned hard left is silent on the right.
  await run("deleteNotes", pid, await noteIds());
  await run("addNote", pid, { ch: 0, tick: 0, len: 240, pitch: 60, vel: 100, pan: -100 });
  const [l, r] = await page.evaluate(([pid, a, b]) => (window as unknown as { __dawble: W }).__dawble.renderPeakLR(pid, a, b), [pid, 0, sec(960)] as const);
  expect(l).toBeGreaterThan(0.05);
  expect(r).toBeLessThan(l * 0.05);
});

test("Piano Roll: note properties, glue, chop, quantize, strum, arpeggiate, chord stamp, slide, Alt+V, zoom presets, lanes", async ({ page }) => {
  await defaultRows(page);
  const roll = pianoRoll(page);
  type N = StoredNote & { pan?: number; fine?: number; slide?: true };
  const run = (f: string, ...args: unknown[]) =>
    page.evaluate(([f, args]) => (window as unknown as { __dawble: { commands: Record<string, (...a: unknown[]) => unknown> } }).__dawble.commands[f as string]!(...(args as unknown[])), [f, args] as const);
  const pid = (await snapshot(page)).patterns.find((p) => p.deleted === null)!.id;
  const all = async () => ((await notes(page)) as N[]).filter((n) => n.ch === 0).sort((a, b) => a.tick - b.tick || a.pitch - b.pitch);
  const clear = async () => run("deleteNotes", pid, (await snapshot(page)).patterns.find((p) => p.deleted === null)!.notes.map((n) => n.id));
  const grid = roll.locator(".pianoroll-scroller");
  await roll.getByRole("combobox", { name: "Channel" }).selectOption("0"); // test browsers keep the last channel
  await roll.getByRole("combobox", { name: "Snap" }).selectOption({ label: "Step" });
  // Double-click a note: its properties.
  await run("addNote", pid, { ch: 0, tick: 0, len: 480, pitch: 60, vel: 100 });
  const at = await gridPoint(page, 0, 60);
  await page.mouse.dblclick(at.x + 4, at.y);
  const props = page.getByRole("dialog", { name: "Note properties" });
  await props.getByRole("spinbutton", { name: "Pan" }).fill("-50");
  await props.getByRole("spinbutton", { name: "Fine pitch" }).fill("100");
  await props.getByRole("button", { name: "Apply" }).click();
  expect((await all())[0]).toMatchObject({ pan: -50, fine: 100 });
  // Copy and paste keep the note's properties (the audit found they were dropped).
  await grid.focus();
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Control+c");
  await run("deleteNotes", pid, (await snapshot(page)).patterns.find((p) => p.deleted === null)!.notes.map((n) => n.id));
  await page.keyboard.press("Control+v");
  await expect.poll(async () => (await all())[0]).toMatchObject({ pan: -50, fine: 100 });
  // Glue: two touching notes of one pitch become one.
  await clear();
  await run("addNote", pid, { ch: 0, tick: 0, len: 240, pitch: 60, vel: 100 });
  await run("addNote", pid, { ch: 0, tick: 240, len: 240, pitch: 60, vel: 100 });
  await grid.focus();
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Control+g");
  expect(await all()).toEqual([expect.objectContaining({ tick: 0, len: 480, pitch: 60 })]);
  // Chop by the snap (a step): two again.
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Control+u");
  expect((await all()).map((n) => [n.tick, n.len])).toEqual([[0, 240], [240, 240]]);
  // Quantize window: an off-grid note is pulled onto the step.
  await clear();
  await run("addNote", pid, { ch: 0, tick: 250, len: 200, pitch: 60, vel: 100 });
  await grid.focus();
  await page.keyboard.press("Alt+q");
  await page.getByRole("dialog", { name: "Quantize" }).getByRole("button", { name: "Apply" }).click();
  expect((await all())[0]).toMatchObject({ tick: 240, len: 200 });
  // Strum a chord from the Tools menu.
  await clear();
  for (const pitch of [60, 64, 67]) await run("addNote", pid, { ch: 0, tick: 0, len: 960, pitch, vel: 100 });
  await roll.getByRole("button", { name: "Tools" }).click();
  await page.getByRole("menuitem", { name: "Strum" }).click();
  await page.getByRole("dialog", { name: "Strum" }).getByRole("button", { name: "Apply" }).click();
  expect((await all()).map((n) => [n.pitch, n.tick])).toEqual([[60, 0], [64, 30], [67, 60]]);
  await grid.focus();
  await page.keyboard.press("Control+z");
  // Arpeggiate the chord: a run of single notes a step apart through its length.
  await roll.getByRole("button", { name: "Tools" }).click();
  await page.getByRole("menuitem", { name: "Arpeggiate" }).click();
  await page.getByRole("dialog", { name: "Arpeggiate" }).getByRole("button", { name: "Apply" }).click();
  expect((await all()).map((n) => n.pitch)).toEqual([60, 64, 67, 60]);
  // Chord stamp: drawing one note places a major chord.
  await clear();
  await roll.getByRole("button", { name: "Tools" }).click();
  await page.getByRole("menuitem", { name: "Chord stamp" }).click();
  await expect(roll.getByRole("combobox", { name: "Chord stamp" })).toHaveValue("maj");
  const c5 = await gridPoint(page, 960, 60);
  await page.mouse.click(c5.x, c5.y);
  expect((await all()).map((n) => n.pitch)).toEqual([60, 64, 67]);
  await roll.getByRole("combobox", { name: "Chord stamp" }).selectOption("");
  // Slide: new notes are slide notes.
  await roll.getByRole("button", { name: "Tools" }).click();
  await page.getByRole("menuitem", { name: "Slide notes" }).click();
  const s = await gridPoint(page, 1920, 62);
  await page.mouse.click(s.x, s.y);
  expect((await all()).find((n) => n.pitch === 62)).toMatchObject({ slide: true });
  await roll.getByRole("button", { name: "Slide" }).click(); // shown while on; a click turns it off
  await expect(roll.getByRole("button", { name: "Slide" })).toHaveCount(0);
  // Alt+V hides the ghosts; Shift+2 zooms to 200 %.
  await grid.focus();
  await page.keyboard.press("Alt+v");
  await expect(roll.getByRole("button", { name: "Ghosts" })).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("Alt+v");
  await page.keyboard.press("Shift+Digit2");
  await expect(roll.getByRole("button", { name: /^Zoom 200%/ })).toBeVisible();
  await page.keyboard.press("Shift+Digit1");
  // The lane: Pan; its top edge drags taller.
  await roll.getByRole("combobox", { name: "Lane" }).selectOption("pan");
  const lane = roll.locator(".pianoroll-vel");
  const before = (await lane.boundingBox())!.height;
  const grip = (await roll.getByRole("separator", { name: "Lane height" }).boundingBox())!;
  await page.mouse.move(grip.x + 200, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + 200, grip.y - 40, { steps: 4 });
  await page.mouse.up();
  expect((await lane.boundingBox())!.height).toBeGreaterThan(before + 20);
  await roll.getByRole("combobox", { name: "Lane" }).selectOption("vel");
  await page.evaluate(() => localStorage.removeItem("dawble:pianoroll:laneH"));
});

test("Piano Roll: double-click a ghost note to edit its channel", async ({ page }) => {
  await defaultRows(page);
  const roll = pianoRoll(page);
  const pid = (await snapshot(page)).patterns.find((p) => p.deleted === null)!.id;
  await page.evaluate((pid) => (window as unknown as { __dawble: { commands: { addNote(p: string, n: unknown): void } } }).__dawble.commands.addNote(pid, { ch: 4, tick: 960, len: 480, pitch: 60, vel: 100 }), pid);
  await roll.getByRole("combobox", { name: "Channel" }).selectOption("0"); // test browsers keep the last channel
  const at = await gridPoint(page, 960, 60);
  await page.mouse.dblclick(at.x + 6, at.y);
  await expect(roll.getByRole("combobox", { name: "Channel" })).toHaveValue("4");
  // The note the first click drew on top of the ghost was taken back.
  expect((await notes(page)).filter((n) => n.ch === 0)).toEqual([]);
});

test("live automation: a Master volume clip at 0 silences the master meter while the song plays; at 80 % it is heard", async ({ page }) => {
  // The Kick on Insert 1, so its own meter shows it is playing.
  await page.evaluate(() => (window as unknown as { __dawble: { commands: { setChannelOut(ch: number, n: number): void } } }).__dawble.commands.setChannelOut(0, 1));
  for (const step of [1, 5, 9, 13]) await page.getByRole("button", { name: `Kick step ${step}`, exact: true }).click();
  const place = await trackPoint(page, 0, 0);
  await page.mouse.click(place.x, place.y);
  await page.keyboard.press("F9");
  await page.getByRole("region", { name: "Mixer" }).getByRole("slider", { name: "Master volume" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Create automation clip" }).click();
  await expect.poll(async () => (await snapshot(page)).clips.some((c) => "auto" in c.clip)).toBe(true);
  const id = (await snapshot(page)).clips.find((c) => "auto" in c.clip)!.id;
  // One bar long, as the pattern clip, so the song repeats every 2 s.
  const curve = (v: number) =>
    page.evaluate(([id, v]) => (window as unknown as { __dawble: { commands: { updateClips(c: unknown[]): void } } }).__dawble.commands.updateClips([{ id, patch: { len: 3840, points: [{ t: 0, v }] } }]), [id, v] as const);
  const levels = () => page.evaluate(() => (window as unknown as { __dawble: { levels(): number[][] } }).__dawble.levels().map((l) => Math.max(l[0] ?? 0, l[1] ?? 0)));
  await curve(0);
  await page.keyboard.press("l");
  await expect(page.getByRole("button", { name: "Song", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Space");
  // The kicks reach their insert, but nothing gets past the master fader.
  let insert = 0;
  let master = 0;
  for (let i = 0; i < 60; i++) {
    const l = await levels();
    insert = Math.max(insert, ...l.slice(1));
    master = Math.max(master, l[0] ?? 0);
    await page.waitForTimeout(20);
  }
  expect(insert).toBeGreaterThan(0.05);
  expect(master).toBeLessThan(0.002);
  // Changed while playing: the master is heard again.
  await curve(0.8);
  await expect.poll(async () => (await levels())[0] ?? 0, { timeout: 4000, intervals: [20] }).toBeGreaterThan(0.05);
  await page.keyboard.press("Space");
});

test("Arrangement view: taller tracks, an overview bar; UI size scales the interface", async ({ page }) => {
  const arr = arrangement(page);
  await expect(arr.locator(".pianoroll-overview-thumb")).toBeVisible();
  const before = (await page.locator(".arrangement-scroller").evaluate((el) => el.scrollHeight));
  await arr.getByRole("button", { name: "Taller tracks" }).click();
  expect(await page.locator(".arrangement-scroller").evaluate((el) => el.scrollHeight)).toBeGreaterThan(before);
  // Size: Large makes the buttons bigger (a scaled size token).
  const height = () => page.getByRole("button", { name: "Kick step 1", exact: true }).evaluate((el) => el.getBoundingClientRect().height);
  const normal = await height();
  await page.getByRole("button", { name: "Theme" }).click();
  await page.getByRole("menuitemradio", { name: "Large" }).click();
  expect(await height()).toBeCloseTo(normal * 1.15, 0);
  // Back to Normal: the choice is remembered, and test browsers are reused.
  await page.getByRole("button", { name: "Theme" }).click();
  await page.getByRole("menuitemradio", { name: "Normal" }).click();
});

test("dragging a docked panel by its title bar floats it and keeps dragging (no Float button needed)", async ({ page }) => {
  const head = page.getByRole("region", { name: "Sequencer" }).locator(".panel-head h2");
  const box = (await head.boundingBox())!;
  await page.mouse.move(box.x + 10, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 60, box.y + 120, { steps: 8 });
  await page.mouse.move(box.x + 160, box.y + 220, { steps: 8 });
  await page.mouse.up();
  const slot = page.getByRole("region", { name: "Sequencer" }).locator("xpath=..");
  await expect(slot).toHaveAttribute("data-floating", "true");
  // The grabbed point stayed under the pointer: the title is where the drag ended.
  const after = (await head.boundingBox())!;
  expect(Math.abs(after.x - (box.x + 150))).toBeLessThan(30);
  expect(Math.abs(after.y - (box.y + 220))).toBeLessThan(30);
  // Dock puts it back (tests share a browser profile).
  await page.getByRole("region", { name: "Sequencer" }).getByRole("button", { name: "Dock" }).click();
  await expect(slot).not.toHaveAttribute("data-floating", "true");
});

test("the docked Sequencer is as tall as its channels, not more", async ({ page }) => {
  const panel = page.getByRole("region", { name: "Sequencer" });
  const rows = panel.locator(".sequencer-rows");
  const fits = () => rows.evaluate((el) => el.scrollHeight - el.clientHeight);
  // No scrolling needed and no empty space under the last row (allow a few pixels of padding).
  expect(await fits()).toBeLessThanOrEqual(1);
  const slack = await rows.evaluate((el) => el.clientHeight - [...el.children].reduce((h, c) => h + (c as HTMLElement).offsetHeight, 0));
  expect(slack).toBeLessThan(40);
});

test("the workspace fits narrow and short viewports, and Reset layout restores the studio", async ({ page }) => {
  await page.getByRole("region", { name: "Piano Roll" }).getByRole("button", { name: "Float", exact: true }).click();
  const panel = page.getByRole("region", { name: "Piano Roll" });
  for (const size of [{ width: 480, height: 380 }, { width: 853, height: 480 }, { width: 1093, height: 614 }, { width: 1920, height: 1080 }]) {
    await page.setViewportSize(size);
    await expect.poll(async () => {
      const box = (await panel.boundingBox())!;
      return box.x >= 0 && box.y >= 0 && box.x + box.width <= size.width + 1 && box.y + box.height <= size.height + 1;
    }).toBe(true);
    expect(await page.locator(".studio").evaluate((el) => el.scrollWidth)).toBeLessThanOrEqual(size.width);
  }
  await page.setViewportSize({ width: 853, height: 480 });
  await page.getByRole("button", { name: "Theme", exact: true }).click();
  await page.getByRole("menuitem", { name: "Reset layout", exact: true }).click();
  await expect(panel.locator("..")).not.toHaveAttribute("data-floating", "true");
  expect((await panel.locator(".pianoroll-body").boundingBox())!.height).toBeGreaterThan(24);
});

test("dragging along a ruler selects bars and playback loops them (FL); a click outside clears the loop", async ({ page }) => {
  const position = () => page.evaluate(() => (window as unknown as { __dawble: { position(): number | null } }).__dawble.position());
  // Piano Roll: an 8-bar pattern, a loop over bars 3–4 dragged on the ruler.
  await page.getByRole("combobox", { name: "Pattern length" }).selectOption({ label: "8 bars" });
  const roll = page.locator(".pianoroll-scroller");
  const fit = pianoRoll(page).locator(".pianoroll-zoom .num");
  await fit.click();
  const rollBox = (await roll.boundingBox())!;
  const width = await roll.evaluate((el) => el.clientWidth);
  const px = (width - 56 - 8) / (8 * BAR);
  const rulerX = (tick: number) => rollBox.x + 56 + tick * px;
  await page.mouse.move(rulerX(2 * BAR) + 1, rollBox.y + 10);
  await page.mouse.down();
  await page.mouse.move(rulerX(4 * BAR) - 1, rollBox.y + 10, { steps: 8 });
  await page.mouse.up();
  await pianoRoll(page).getByRole("button", { name: "Play pattern" }).click();
  const seen: number[] = [];
  for (let i = 0; i < 24; i++) {
    const p = await position();
    if (p !== null) seen.push(p);
    await page.waitForTimeout(150);
  }
  await page.keyboard.press("Space");
  expect(seen.length).toBeGreaterThan(10);
  // At 130 BPM two bars last 3.7 s, so 3.6 s of playing stays inside them (it starts at the loop).
  for (const p of seen) {
    expect(p).toBeGreaterThanOrEqual(2 * BAR - 1);
    expect(p).toBeLessThan(4 * BAR + 1);
  }
  // A click on the ruler outside the loop clears it: playback then covers the whole pattern.
  await page.mouse.click(rulerX(BAR / 2), rollBox.y + 10);
  await pianoRoll(page).getByRole("button", { name: "Play pattern" }).click();
  await expect.poll(position).toBeLessThan(2 * BAR);
  await page.keyboard.press("Space");

  // Arrangement: two clips, a loop over bar 2 only, Song mode.
  await trackPoint(page, 0, 0).then((p) => page.mouse.click(p.x, p.y));
  await trackPoint(page, BAR, 0).then((p) => page.mouse.click(p.x, p.y));
  const arr = (await page.locator(".arrangement-scroller").boundingBox())!;
  const songX = (tick: number) => arr.x + 104 + (tick * 48) / BAR;
  await page.mouse.move(songX(BAR) + 1, arr.y + 10);
  await page.mouse.down();
  await page.mouse.move(songX(2 * BAR) - 1, arr.y + 10, { steps: 6 });
  await page.mouse.up();
  await page.keyboard.press("Space");
  const song: number[] = [];
  for (let i = 0; i < 20; i++) {
    const p = await position();
    if (p !== null) song.push(p);
    await page.waitForTimeout(150);
  }
  await page.keyboard.press("Space");
  expect(song.length).toBeGreaterThan(10);
  for (const p of song) {
    expect(p).toBeGreaterThanOrEqual(BAR - 1);
    expect(p).toBeLessThan(2 * BAR + 1);
  }
});
