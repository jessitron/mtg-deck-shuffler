import { test, expect, Browser, Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import {
  center,
  discardCard,
  dragCardTo,
  dragCenterTo,
  dragPointTo,
  expectTapped,
  marqueeSelect,
  openTable,
  placeCard,
  runningAnimationDurations,
  zoomToFit,
} from "./helpers";

const DOUBLE_CLICK_WINDOW_MS = 500;

const zoneSelector = (zone: string, tableSlug: string) => `[data-shape-id="shape:region-${zone}-${tableSlug}-e2e-seat"]`;

const cardSelector = (instanceId: string) => `#shape\\:card-${instanceId}`;

async function zIndexOf(page: Page, instanceId: string): Promise<number> {
  const wrapper = page.locator(`.tl-shape[data-shape-id="shape:card-${instanceId}"]`);
  return wrapper.evaluate((el) => Number((el as HTMLElement).style.zIndex));
}

async function expectInFront(page: Page, front: string, behind: string) {
  await expect(async () => {
    expect(await zIndexOf(page, front)).toBeGreaterThan(await zIndexOf(page, behind));
  }).toPass({ timeout: 5000 });
}

async function clickLeftEdgeOf(page: Page, instanceId: string, screenInset: number) {
  const box = await page.locator(cardSelector(instanceId)).boundingBox();
  if (!box) throw new Error(`no bounding box for card ${instanceId}`);
  await page.mouse.click(box.x + screenInset, box.y + box.height / 2);
}

/** Two cards in the zone, `buried` under `covering`, with `buried`'s left edge showing. */
async function overlapInZone(page: Page, zone: string, buried: string, covering: string) {
  const target = await center(page.locator(zone));
  await dragCenterTo(page, page.locator(cardSelector(covering)), { x: target.x + 10, y: target.y });
  await dragCenterTo(page, page.locator(cardSelector(buried)), { x: target.x - 10, y: target.y });
  await page.waitForTimeout(DOUBLE_CLICK_WINDOW_MS);
}

/** The tap swings each card plays, from now on. */
async function countSwings(page: Page): Promise<(instanceId: string) => Promise<number[]>> {
  await page.evaluate(() => {
    const swings: Record<string, number[]> = ((window as any).swings = {});
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (keyframes, options) {
      const id = this.matches(".tl-image-container") ? this.parentElement?.id : undefined;
      if (id) (swings[id] ??= []).push((options as KeyframeAnimationOptions).duration as number);
      return animate.call(this, keyframes, options);
    };
  });
  return (instanceId) => page.evaluate((id) => (window as any).swings[id] ?? [], `shape:card-${instanceId}`);
}

async function stopsSwinging(page: Page, instanceId: string) {
  await expect(async () => {
    expect(await runningAnimationDurations(page, instanceId)).toHaveLength(0);
  }).toPass({ timeout: 3000 });
}

async function tapFromTheMenu(page: Page, instanceId: string) {
  await page.locator(cardSelector(instanceId)).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Tap", exact: true }).click();
  await expectTapped(page, instanceId, true);
  await stopsSwinging(page, instanceId);
}

async function secondPlayer(browser: Browser, tableSlug: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await openTable(page, tableSlug);
  return page;
}

for (const zoneName of ["graveyard", "exile"]) {
  test(`clicking a buried card in the ${zoneName} brings it to the front for everyone, without tapping it`, async ({
    page,
    browser,
    baseURL,
  }) => {
    const tableSlug = `verify-front-${zoneName}-${Date.now()}`;
    await openTable(page, tableSlug);
    const buried = randomUUID();
    const covering = randomUUID();
    await placeCard(page, baseURL, tableSlug, buried);
    await placeCard(page, baseURL, tableSlug, covering);
    await zoomToFit(page);
    await overlapInZone(page, zoneSelector(zoneName, tableSlug), buried, covering);
    await expectInFront(page, covering, buried);

    await clickLeftEdgeOf(page, buried, 10);

    await expectInFront(page, buried, covering);
    await expectTapped(page, buried, false);

    const canvas = await page.locator(".tl-canvas").boundingBox();
    if (!canvas) throw new Error("no canvas bounding box");
    await page.mouse.click(canvas.x + 20, canvas.y + 20);

    const peer = await secondPlayer(browser, tableSlug);
    await expectInFront(peer, buried, covering);
    await expectTapped(peer, buried, false);
    await expectInFront(page, buried, covering);
    await peer.context().close();
  });
}

test("a discarded card in the real cascade comes to the front from its visible strip at table zoom", async ({ page, baseURL }) => {
  const tableSlug = `verify-front-cascade-${Date.now()}`;
  await openTable(page, tableSlug);
  const bottom = randomUUID();
  const middle = randomUUID();
  const top = randomUUID();
  await discardCard(page, baseURL, tableSlug, bottom);
  const middleCard = await discardCard(page, baseURL, tableSlug, middle);
  await discardCard(page, baseURL, tableSlug, top);

  const bottomBox = await page.locator(cardSelector(bottom)).boundingBox();
  const middleBox = await middleCard.boundingBox();
  if (!bottomBox || !middleBox) throw new Error("missing bounding box");
  const strip = middleBox.x - bottomBox.x;
  expect(strip).toBeGreaterThan(0);

  await clickLeftEdgeOf(page, bottom, strip / 2);

  await expectInFront(page, bottom, top);
  await expectInFront(page, bottom, middle);
  await expectTapped(page, bottom, false);
});

test("Ctrl+Z puts a raised card back where it was", async ({ page, baseURL }) => {
  const tableSlug = `verify-front-undo-${Date.now()}`;
  await openTable(page, tableSlug);
  const buried = randomUUID();
  const covering = randomUUID();
  await placeCard(page, baseURL, tableSlug, buried);
  await placeCard(page, baseURL, tableSlug, covering);
  await zoomToFit(page);
  await overlapInZone(page, zoneSelector("graveyard", tableSlug), buried, covering);

  await clickLeftEdgeOf(page, buried, 10);
  await expectInFront(page, buried, covering);

  await page.keyboard.press("ControlOrMeta+z");
  await expectInFront(page, covering, buried);
});

test("clicking a front card does nothing, and does not use up an undo", async ({ page, baseURL }) => {
  const tableSlug = `verify-front-noop-${Date.now()}`;
  await openTable(page, tableSlug);
  const battlefield = randomUUID();
  const discarded = randomUUID();
  await placeCard(page, baseURL, tableSlug, battlefield);
  const inGraveyard = await placeCard(page, baseURL, tableSlug, discarded);
  await zoomToFit(page);
  await dragCardTo(page, inGraveyard, zoneSelector("graveyard", tableSlug));
  await page.waitForTimeout(DOUBLE_CLICK_WINDOW_MS);

  await page.locator(cardSelector(battlefield)).click();
  await expectTapped(page, battlefield, true);
  await page.waitForTimeout(DOUBLE_CLICK_WINDOW_MS);
  await inGraveyard.click();
  await expectTapped(page, discarded, false);

  await page.keyboard.press("ControlOrMeta+z");
  await expectTapped(page, battlefield, false);
});

test("a card only overlapping the graveyard taps, and so does one dragged back out", async ({ page, baseURL }) => {
  const tableSlug = `verify-front-outside-${Date.now()}`;
  await openTable(page, tableSlug);
  const instanceId = randomUUID();
  const card = await placeCard(page, baseURL, tableSlug, instanceId);
  await zoomToFit(page);
  const stackSpot = await center(card);
  const graveyard = page.locator(zoneSelector("graveyard", tableSlug));

  await dragCardTo(page, card, zoneSelector("graveyard", tableSlug));
  await dragCenterTo(page, card, stackSpot);
  await page.waitForTimeout(DOUBLE_CLICK_WINDOW_MS);
  await card.click();
  await expectTapped(page, instanceId, true);
  await page.waitForTimeout(DOUBLE_CLICK_WINDOW_MS);
  await card.click();
  await expectTapped(page, instanceId, false);
  await page.waitForTimeout(DOUBLE_CLICK_WINDOW_MS);

  const zoneBox = await graveyard.boundingBox();
  const cardBox = await card.boundingBox();
  if (!zoneBox || !cardBox) throw new Error("missing bounding box");
  await dragCenterTo(page, card, { x: zoneBox.x + zoneBox.width / 2, y: zoneBox.y - cardBox.height / 4 });
  await page.waitForTimeout(DOUBLE_CLICK_WINDOW_MS);
  await card.click();
  await expectTapped(page, instanceId, true);
});

test("a mixed selection: the battlefield card taps alone, the graveyard card raises alone, and the selection survives", async ({
  page,
  baseURL,
}) => {
  const tableSlug = `verify-front-marquee-${Date.now()}`;
  await openTable(page, tableSlug);
  const discarded = randomUUID();
  const battlefield = randomUUID();
  const inGraveyard = await placeCard(page, baseURL, tableSlug, discarded);
  const onStack = await placeCard(page, baseURL, tableSlug, battlefield);
  await zoomToFit(page);
  const stackSpot = await center(onStack);
  await dragCardTo(page, onStack, zoneSelector("graveyard", tableSlug));
  await dragCardTo(page, inGraveyard, zoneSelector("graveyard", tableSlug));
  await dragCenterTo(page, onStack, stackSpot);
  await page.waitForTimeout(DOUBLE_CLICK_WINDOW_MS);
  await marqueeSelect(page, [discarded, battlefield]);

  await onStack.click();
  await expectTapped(page, battlefield, true);
  await page.waitForTimeout(DOUBLE_CLICK_WINDOW_MS);
  await expectTapped(page, discarded, false);

  // First click raises the card past `battlefield`; the second lands on a card already in front.
  await inGraveyard.click();
  await expectInFront(page, discarded, battlefield);
  await page.waitForTimeout(DOUBLE_CLICK_WINDOW_MS);
  await inGraveyard.click();
  await page.waitForTimeout(DOUBLE_CLICK_WINDOW_MS);
  await expectTapped(page, battlefield, true);
  await expectTapped(page, discarded, false);

  const beforeDiscarded = await inGraveyard.boundingBox();
  const beforeBattlefield = await onStack.boundingBox();
  await page.locator(".tl-container").evaluate((el) => (el as HTMLElement).focus());
  await page.keyboard.press("Shift+ArrowRight");
  await expect(async () => {
    expect((await inGraveyard.boundingBox())!.x).toBeGreaterThan(beforeDiscarded!.x);
    expect((await onStack.boundingBox())!.x).toBeGreaterThan(beforeBattlefield!.x);
  }).toPass({ timeout: 3000 });
});

test("a tapped card raises without moving or swinging, and the menu can still untap it", async ({ page, browser, baseURL }) => {
  const tableSlug = `verify-front-tapped-${Date.now()}`;
  await openTable(page, tableSlug);
  const tapped = randomUUID();
  const covering = randomUUID();
  await placeCard(page, baseURL, tableSlug, tapped);
  await placeCard(page, baseURL, tableSlug, covering);
  await zoomToFit(page);
  const card = page.locator(cardSelector(tapped));
  const target = await center(page.locator(zoneSelector("graveyard", tableSlug)));
  await dragCenterTo(page, page.locator(cardSelector(covering)), { x: target.x + 150, y: target.y });
  await dragCenterTo(page, card, { x: target.x - 10, y: target.y });
  await tapFromTheMenu(page, tapped);
  await dragCenterTo(page, page.locator(cardSelector(covering)), { x: target.x + 10, y: target.y });
  await page.waitForTimeout(DOUBLE_CLICK_WINDOW_MS);

  const peer = await secondPlayer(browser, tableSlug);
  await expectInFront(peer, covering, tapped);
  const box = await card.boundingBox();
  const swings = [await countSwings(page), await countSwings(peer)];

  await clickLeftEdgeOf(page, tapped, 10);

  await expectInFront(page, tapped, covering);
  await expectInFront(peer, tapped, covering);
  await expectTapped(page, tapped, true);
  expect(await card.boundingBox()).toEqual(box);
  for (const count of swings) expect(await count(tapped)).toEqual([]);

  await page.waitForTimeout(DOUBLE_CLICK_WINDOW_MS);
  await card.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Untap", exact: true }).click();
  await expect(async () => {
    expect(await runningAnimationDurations(page, tapped)).toContain(500);
  }).toPass({ timeout: 1000 });
  await expectTapped(page, tapped, false);
  await peer.context().close();
});

for (const zoneName of ["graveyard", "exile"]) {
  test(`a tapped card dropped in the ${zoneName} turns upright where it lands, for everyone, with one swing and one undo`, async ({ page, browser, baseURL }) => {
    const tableSlug = `verify-upright-${zoneName}-${Date.now()}`;
    await openTable(page, tableSlug);
    const id = randomUUID();
    const card = await placeCard(page, baseURL, tableSlug, id);
    await zoomToFit(page);
    await card.click();
    await expectTapped(page, id, true);
    await stopsSwinging(page, id);
    const start = await center(card);
    const peer = await secondPlayer(browser, tableSlug);
    await expectTapped(peer, id, true);
    const swings = [await countSwings(page), await countSwings(peer)];

    const zone = zoneSelector(zoneName, tableSlug);
    const target = await center(page.locator(zone));
    await dragCardTo(page, card, zone);
    for (const player of [page, peer]) await expectTapped(player, id, false);
    const landed = await center(card);
    expect(Math.hypot(landed.x - target.x, landed.y - target.y), "its middle stays where it was let go").toBeLessThan(2);
    await page.waitForTimeout(600);
    for (const count of swings) expect(await count(id)).toEqual([500]);

    await page.keyboard.press("ControlOrMeta+z");
    for (const player of [page, peer]) await expectTapped(player, id, true);
    const back = await center(card);
    expect(Math.hypot(back.x - start.x, back.y - start.y), "one undo puts it back, tapped").toBeLessThan(2);
    await peer.context().close();
  });
}

test("cards dragged into the graveyard together all end upright, and only the tapped ones swing", async ({ page, baseURL }) => {
  const tableSlug = `verify-upright-together-${Date.now()}`;
  await openTable(page, tableSlug);
  const [tappedA, upright, tappedB] = [randomUUID(), randomUUID(), randomUUID()];
  const ids = [tappedA, upright, tappedB];
  for (const id of ids) await placeCard(page, baseURL, tableSlug, id);
  await zoomToFit(page);
  const middle = await center(page.locator(zoneSelector("graveyard", tableSlug)));
  const stack = await center(page.locator(cardSelector(tappedA)));
  // Topmost first, so each is clear of the next one's grip.
  const spread = [-30, 0, 30];
  for (const i of [2, 1, 0]) await dragCenterTo(page, page.locator(cardSelector(ids[i])), { x: stack.x + 3 * spread[i], y: stack.y - 60 });
  await page.waitForTimeout(DOUBLE_CLICK_WINDOW_MS);
  for (const id of [tappedA, tappedB]) await tapFromTheMenu(page, id);
  for (const i of [0, 2]) await dragCenterTo(page, page.locator(cardSelector(ids[i])), { x: stack.x + spread[i], y: stack.y - 60 });
  await page.waitForTimeout(DOUBLE_CLICK_WINDOW_MS);
  await marqueeSelect(page, ids);
  const count = await countSwings(page);
  await dragPointTo(page, { x: stack.x, y: stack.y - 60 }, middle);
  for (const id of ids) await expectTapped(page, id, false);
  for (const [i, id] of ids.entries()) expect(Math.abs((await center(page.locator(cardSelector(id)))).x - middle.x - spread[i])).toBeLessThan(2);
  await page.waitForTimeout(600);
  expect([await count(tappedA), await count(upright), await count(tappedB)]).toEqual([[500], [], [500]]);
});

test("a discarded card that's tapped in the graveyard stays tapped through a nudge there", async ({ page, baseURL }) => {
  const tableSlug = `verify-upright-nudge-${Date.now()}`;
  await openTable(page, tableSlug);
  const id = randomUUID();
  const card = await discardCard(page, baseURL, tableSlug, id);
  await tapFromTheMenu(page, id);
  const at = await center(card);
  await dragCenterTo(page, card, { x: at.x + 15, y: at.y });
  await page.waitForTimeout(300);
  expect((await center(card)).x).toBeGreaterThan(at.x + 10);
  await expectTapped(page, id, true);
});
