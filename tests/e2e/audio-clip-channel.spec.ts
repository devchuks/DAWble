import { expect, test } from "./fixtures";
import type { Page } from "@playwright/test";

function toneFile(page: Page, name: string) {
  return page.evaluateHandle(async (name) => {
    const wavPath = "/src/audio/wav.ts";
    const { encodeWav } = await import(wavPath) as typeof import("../../src/audio/wav");
    const audio = new AudioBuffer({ length: 22050, sampleRate: 22050 });
    const data = audio.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = 0.6 * Math.sin(2 * Math.PI * 220 * i / audio.sampleRate);
    const transfer = new DataTransfer();
    transfer.items.add(new File([encodeWav(audio)], name, { type: "audio/wav" }));
    return transfer;
  }, name);
}

test("dropping audio creates a linked Channel Rack row, and deleting it removes its clips", async ({ page }) => {
  await page.goto("/device");
  const scroller = page.locator(".arrangement-scroller");
  const file = await toneFile(page, "Clip Tone.wav");
  const box = (await scroller.boundingBox())!;
  const snapshot = () => page.evaluate(() => {
    const { store } = (window as unknown as { __dawble: { store: { get(): {
      clips: { clip: { channel?: number } }[];
      channels: { ch: number; name: string; audioClip?: true; deleted: number | null }[];
    } } } }).__dawble;
    return store.get();
  });
  const peak = () => page.evaluate(() =>
    (window as unknown as { __dawble: { renderSongPeak(): Promise<number> } }).__dawble.renderSongPeak(),
  );
  for (let i = 0; i < 2; i++) {
    const at = { clientX: box.x + 110 + i * 48, clientY: box.y + 40 };
    await scroller.dispatchEvent("dragover", { dataTransfer: file, ...at });
    await scroller.dispatchEvent("drop", { dataTransfer: file, ...at });
    await expect.poll(async () => (await snapshot()).clips.length).toBe(i + 1);
  }
  const rack = page.getByRole("region", { name: "Sequencer" });
  const name = rack.getByRole("button", { name: "Clip Tone", exact: true });
  await expect(name).toHaveCount(1);
  const added = (await snapshot()).channels.find((channel) => channel.name === "Clip Tone");
  expect(added).toMatchObject({ audioClip: true, deleted: null });
  expect((await snapshot()).clips.map(({ clip }) => clip.channel)).toEqual([added!.ch, added!.ch]);
  await name.click();
  const settings = page.getByRole("dialog", { name: "Clip Tone channel settings" });
  await expect(settings.getByRole("heading", { name: "Audio Clip" })).toBeVisible();
  await settings.getByRole("combobox", { name: "Clip Tone mixer track" }).selectOption({ label: "Insert 1" });
  await page.keyboard.press("Escape");
  await expect(settings).toBeHidden();
  expect(await peak()).toBeGreaterThan(0.1);
  await page.getByRole("button", { name: "Song", exact: true }).click();
  await page.keyboard.press("Space");
  await expect.poll(() => page.evaluate(() => {
    const { levels } = (window as unknown as { __dawble: { levels(): [number, number][] } }).__dawble;
    return levels()[1]?.[0] ?? 0;
  })).toBeGreaterThan(0.05);
  await page.keyboard.press("Space");
  const mute = rack.getByRole("button", { name: "Mute Clip Tone" });
  await mute.click();
  expect(await peak()).toBeLessThan(0.001);
  await mute.click();
  await name.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete channel", exact: true }).click();
  await expect(name).toHaveCount(0);
  expect((await snapshot()).clips).toHaveLength(0);
  await page.keyboard.press("Control+z");
  await expect(name).toHaveCount(1);
  expect((await snapshot()).clips.map(({ clip }) => clip.channel)).toEqual([added!.ch, added!.ch]);
});

test("Stretch keeps pitch by default, Resample changes it, and Fit to tempo follows BPM changes", async ({ page }) => {
  await page.goto("/device");
  const scroller = page.locator(".arrangement-scroller");
  const box = (await scroller.boundingBox())!;
  const file = await toneFile(page, "Tone.wav");
  const at = { clientX: box.x + 110, clientY: box.y + 40 };
  await scroller.dispatchEvent("dragover", { dataTransfer: file, ...at });
  await scroller.dispatchEvent("drop", { dataTransfer: file, ...at });
  const clip = () => page.evaluate(() => {
    const { store } = (window as unknown as { __dawble: { store: { get(): import("../../shared/doc").ProjectSnapshot } } }).__dawble;
    return store.get().clips[0]?.clip;
  });
  await expect.poll(clip).toMatchObject({ len: 1920 });
  await page.getByRole("button", { name: "Stretch", exact: true }).click();
  const right = box.x + 104 + 24;
  await page.mouse.move(right - 2, at.clientY);
  await page.keyboard.down("Alt");
  await page.mouse.down();
  await page.mouse.move(right + 22, at.clientY, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.up("Alt");
  await expect.poll(clip).toMatchObject({ len: 3840, speed: 0.5, stretchMode: "stretch" });

  const audio = () => page.evaluate(async () => {
    const path = "/src/audio/program.ts";
    const { songProgram } = await import(path) as typeof import("../../src/audio/program");
    const { store, engine } = (window as unknown as { __dawble: {
      store: { get(): import("../../shared/doc").ProjectSnapshot };
      engine: import("../../src/audio/engine").AudioEngine;
    } }).__dawble;
    const project = store.get();
    const wave = await engine.render(songProgram(project.clips, project.patterns), project.bpm);
    const samples = wave.getChannelData(0);
    const start = Math.floor(wave.sampleRate * 0.1);
    const end = Math.floor(wave.sampleRate * 0.6);
    let crossings = 0;
    for (let i = start; i < end; i++) if (samples[i]! <= 0 && samples[i + 1]! > 0) crossings++;
    let last = samples.length - 1;
    while (last > 0 && Math.abs(samples[last]!) < 0.02) last--;
    return { pitch: 2 * crossings, seconds: last / wave.sampleRate };
  });
  const menu = async (item: string) => {
    await page.keyboard.down("Shift");
    await page.mouse.click(at.clientX + 6, at.clientY, { button: "right" });
    await page.keyboard.up("Shift");
    await page.getByRole("menuitem", { name: item, exact: true }).click();
  };

  expect(Math.abs((await audio()).pitch - 220)).toBeLessThanOrEqual(4);
  await menu("Use Resample");
  expect(Math.abs((await audio()).pitch - 110)).toBeLessThanOrEqual(4);
  await menu("Use Stretch");
  await menu("Fit to tempo…");
  const fit = page.getByRole("dialog", { name: "Fit to tempo" });
  await fit.getByRole("spinbutton", { name: "Source BPM" }).fill("180");
  await fit.getByRole("button", { name: "Fit", exact: true }).click();
  await expect.poll(clip).toMatchObject({ len: 2880, fitTempo: 180, stretchMode: "stretch" });
  expect((await audio()).seconds).toBeCloseTo(1.5, 1);
  await page.evaluate(() => (window as unknown as { __dawble: { commands: { setBpm(bpm: number): void } } }).__dawble.commands.setBpm(200));
  expect((await audio()).seconds).toBeCloseTo(0.9, 1);
  expect(Math.abs((await audio()).pitch - 220)).toBeLessThanOrEqual(4);

  const named = await toneFile(page, "Tone 90 BPM.wav");
  const second = { clientX: at.clientX + 48, clientY: at.clientY + 40 };
  await scroller.dispatchEvent("dragover", { dataTransfer: named, ...second });
  await scroller.dispatchEvent("drop", { dataTransfer: named, ...second });
  await expect.poll(() => page.evaluate(() => {
    const { store } = (window as unknown as { __dawble: { store: { get(): import("../../shared/doc").ProjectSnapshot } } }).__dawble;
    return store.get().clips.find(({ clip }) => clip.track === 1)?.clip;
  })).toMatchObject({ len: 1440, fitTempo: 90, stretchMode: "stretch" });
});

test("the Sound Browser confirms removing a used sound and Undo restores its Arrangement clip", async ({ page }) => {
  await page.goto("/device");
  const scroller = page.locator(".arrangement-scroller");
  const box = (await scroller.boundingBox())!;
  const file = await toneFile(page, "Project Tone.wav");
  const at = { clientX: box.x + 110, clientY: box.y + 40 };
  await scroller.dispatchEvent("dragover", { dataTransfer: file, ...at });
  await scroller.dispatchEvent("drop", { dataTransfer: file, ...at });
  const project = page.getByRole("region", { name: "Project samples" });
  await project.getByRole("button", { name: /^Project\b/ }).first().click();
  const row = project.getByRole("button", { name: /^Project Tone\.wav\b/ });
  await expect(row).toBeVisible();
  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "Delete sound" });
  await expect(confirm).toContainText("1 channel and 1 clip");
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(row).toBeVisible();
  await row.focus();
  await page.keyboard.press("Delete");
  await confirm.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(row).toHaveCount(0);
  const clipCount = () => page.evaluate(() => {
    const { store } = (window as unknown as { __dawble: { store: { get(): import("../../shared/doc").ProjectSnapshot } } }).__dawble;
    return store.get().clips.length;
  });
  expect(await clipCount()).toBe(0);
  await page.keyboard.press("Control+z");
  await expect(row).toBeVisible();
  expect(await clipCount()).toBe(1);
});
