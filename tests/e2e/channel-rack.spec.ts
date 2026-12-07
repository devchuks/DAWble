import { expect, test } from "./fixtures";

test("dragging the Channel Rack name edge widens every channel and reload keeps the width", async ({ page }) => {
  await page.goto("/device");
  const rack = page.getByRole("region", { name: "Sequencer" });
  const grip = rack.getByRole("separator", { name: "Resize channel names" });
  const names = rack.locator(".seqrow-name");
  const width = async () => await names.evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().width));
  await expect(grip).toBeVisible();
  const original = await width();
  const box = (await grip.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 110, y, { steps: 6 });
  await page.mouse.up();
  await expect.poll(width).toEqual(original.map((n) => n + 110));
  await page.reload();
  await expect.poll(width).toEqual(original.map((n) => n + 110));
  await grip.dblclick();
  await expect.poll(width).toEqual(original);
});
