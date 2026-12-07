import { expect, test } from "./fixtures";

test("the sound browser remembers a folder and lists files beyond 2000", async ({ page }) => {
  const name = "Local drum kits";
  await page.addInitScript((name) => {
    Object.defineProperty(window, "showDirectoryPicker", {
      configurable: true,
      value: async () => (await navigator.storage.getDirectory()).getDirectoryHandle(name),
    });
  }, name);
  await page.goto("/device");
  await page.evaluate(async (name) => {
    const root = await navigator.storage.getDirectory();
    const kit = await root.getDirectoryHandle(name, { create: true });
    const sounds = await kit.getDirectoryHandle("Hits", { create: true });
    for (let start = 0; start < 2006; start += 100) {
      const count = Math.min(100, 2006 - start);
      await Promise.all(Array.from({ length: count }, (_, i) => sounds.getFileHandle(`Sample ${start + i}.wav`, { create: true })));
    }
  }, name);

  const browser = page.getByRole("navigation", { name: "Browser" });
  await browser.getByRole("button", { name: "Open folder", exact: true }).click();
  const folder = browser.getByRole("button", { name, exact: true });
  await expect(folder).toHaveAttribute("aria-expanded", "false");
  await folder.click();
  const hits = browser.getByRole("button", { name: "Hits", exact: true });
  await expect(hits).toHaveAttribute("aria-expanded", "false");
  await hits.click();
  await expect(browser.getByRole("button", { name: "Show more", exact: true })).toBeVisible();
  await browser.getByRole("searchbox", { name: "Search sounds" }).fill("Sample 2005");
  await expect(browser.getByRole("button", { name: "Sample 2005.wav", exact: true })).toBeVisible();

  await page.reload();
  await expect(folder).toHaveAttribute("aria-expanded", "true");
  await expect(hits).toHaveAttribute("aria-expanded", "true");
  await browser.getByRole("searchbox", { name: "Search sounds" }).fill("Sample 2005");
  await expect(browser.getByRole("button", { name: "Sample 2005.wav", exact: true })).toBeVisible();
});
