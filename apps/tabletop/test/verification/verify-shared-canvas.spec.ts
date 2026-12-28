import { test, expect, Browser } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { center, dragBy, placeCard, zoomToFit } from "./helpers";

async function openTable(browser: Browser, tableSlug: string) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`/t/${tableSlug}`);
  await expect(page.locator(".tl-canvas")).toBeVisible({ timeout: 15000 });
  return { context, page };
}

test("two contexts share a room: draw in one, see it in the other", async ({ browser }) => {
  const tableSlug = `verify-shared-${Date.now()}`;
  const alice = await openTable(browser, tableSlug);
  const bob = await openTable(browser, tableSlug);

  // Alice draws a stroke with the draw tool
  await alice.page.keyboard.press("d");
  const canvas = alice.page.locator(".tl-canvas");
  const box = (await canvas.boundingBox())!;
  const startX = box.x + box.width / 2;
  const startY = box.y + box.height / 2;
  await alice.page.mouse.move(startX, startY);
  await alice.page.mouse.down();
  await alice.page.mouse.move(startX + 120, startY + 60, { steps: 10 });
  await alice.page.mouse.up();

  // Alice sees her own shape...
  await expect(alice.page.locator(".tl-shape")).toHaveCount(1, { timeout: 10000 });
  // ...and Bob sees it arrive over the sync server
  await expect(bob.page.locator(".tl-shape")).toHaveCount(1, { timeout: 10000 });

  await alice.context.close();
  await bob.context.close();
});

test("two contexts share a room: drag a card in one, see it land in the other, and still there after a reload", async ({ browser, baseURL }) => {
  const tableSlug = `verify-shared-card-${Date.now()}`;
  const alice = await openTable(browser, tableSlug);
  const bob = await openTable(browser, tableSlug);
  const instanceId = randomUUID();
  const alicesView = await placeCard(alice.page, baseURL, tableSlug, instanceId);
  const bobsView = bob.page.locator(`#shape\\:card-${instanceId}`);
  await expect(bobsView).toBeAttached();
  for (const { page } of [alice, bob]) await zoomToFit(page);

  const before = await center(bobsView);
  await dragBy(alice.page, alicesView, 150, 90);

  // Same window size and zoom, so the card shows at the same place in both.
  const landed = await center(alicesView);
  expect(Math.abs(landed.x - before.x)).toBeGreaterThan(50);
  const bobSeesIt = () =>
    expect(async () => {
      const seen = await center(bobsView);
      expect(Math.abs(seen.x - landed.x)).toBeLessThan(3);
      expect(Math.abs(seen.y - landed.y)).toBeLessThan(3);
    }).toPass({ timeout: 5_000 });
  await bobSeesIt();

  await bob.page.reload();
  await expect(bobsView).toBeAttached({ timeout: 15_000 });
  await zoomToFit(bob.page);
  await bobSeesIt();

  await alice.context.close();
  await bob.context.close();
});
