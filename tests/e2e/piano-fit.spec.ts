import { expect, test } from "./fixtures";

test("Piano Roll Fit shows the whole pattern and chord notes on a small high-DPI viewport", async ({ page }) => {
  await page.setViewportSize({ width: 853, height: 480 });
  await page.goto("/device");
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 853, height: 480, deviceScaleFactor: 2, mobile: false,
  });
  const roll = page.getByRole("region", { name: "Piano Roll" });
  await expect(roll).toBeVisible();
  await page.evaluate(() => {
    const { store, commands } = (window as unknown as { __dawble: {
      store: { get(): import("../../shared/doc").ProjectSnapshot };
      commands: import("../../shared/commands").Commands;
    } }).__dawble;
    const pattern = store.get().patterns[0]!.id;
    commands.setPatternLength(pattern, 256);
    commands.addNotes(pattern, [
      { ch: 4, pitch: 24, tick: 0, len: 960, vel: 127 },
      ...[60, 64, 67].map((pitch) => ({ ch: 4, pitch, tick: 3840, len: 1920, vel: 127 })),
      { ch: 4, pitch: 96, tick: 60480, len: 960, vel: 127 },
    ]);
  });
  await roll.getByRole("button", { name: "Zoom in", exact: true }).click();
  await roll.getByRole("button", { name: "Fit", exact: true }).click();
  const canvas = roll.locator(".pianoroll-canvas").nth(1);
  await expect.poll(() => canvas.evaluate((el: HTMLCanvasElement) => {
    const width = el.getBoundingClientRect().width;
    const scale = el.width / width;
    const px = (width - 56 - 8) / 61440;
    const verticalBands = (tick: number) => {
      const x = Math.round((56 + tick * px + 1) * scale);
      const pixels = el.getContext("2d")!.getImageData(x, 0, 1, el.height).data;
      let active = false;
      let bands = 0;
      for (let i = 3; i < pixels.length; i += 4) {
        const visible = pixels[i]! > 20;
        if (visible && !active) bands++;
        active = visible;
      }
      return bands;
    };
    return { scale, first: verticalBands(0), chord: verticalBands(3840), last: verticalBands(60480) };
  })).toEqual({ scale: 2, first: 1, chord: 3, last: 1 });

  const scroller = roll.locator(".pianoroll-scroller");
  expect(await scroller.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await roll.getByRole("button", { name: "Float", exact: true }).click();
  await expect(roll.locator("..")).toHaveAttribute("data-floating", "true");
  await expect.poll(async () => {
    const bounds = (await roll.boundingBox())!;
    return bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= 853 && bounds.y + bounds.height <= 480;
  }).toBe(true);
  await page.getByRole("button", { name: "Theme", exact: true }).click();
  await page.getByRole("menuitem", { name: "Reset layout", exact: true }).click();
  await expect(roll.locator("..")).not.toHaveAttribute("data-floating", "true");
  await expect(roll.getByRole("button", { name: /^Zoom 100%/ })).toBeVisible();
});
