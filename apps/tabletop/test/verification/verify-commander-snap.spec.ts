import { test, expect, Locator, Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import {
  center,
  dragBy,
  dragCenterTo,
  dragPointTo,
  expectTapped,
  joinSeat,
  marqueeSelect,
  openTable,
  placeCard,
  runningAnimationDurations,
  zoomToFit,
} from "./helpers";

const SEAT = "e2e-seat";

const FRONT_IMAGE_URL = "https://cards.scryfall.io/normal/front/6/8/688b73bb-7952-4a1b-a878-49f13cf3ba25.jpg";
const CARD_BACK_IMAGE_URL = "https://example.com/e2e-card-back-snap.jpg";
const BACK_IMAGE_URL = "https://example.com/e2e-commander-back.jpg";

function commander(instanceId: string, cardName: string, backImageUrl: string | null = null) {
  return {
    card: { cardDefinitionId: randomUUID(), instanceId },
    cardName,
    frontImageUrl: FRONT_IMAGE_URL,
    backImageUrl,
  };
}

async function chooseFromCardMenu(page: Page, card: Locator, label: string) {
  await card.click({ button: "right" });
  await page.getByRole("menuitem", { name: label, exact: true }).click();
}

async function expectShowingImage(card: Locator, url: string) {
  await expect(card.locator("img")).toHaveAttribute("src", url, { timeout: 5000 });
}

function cardLocator(page: Page, instanceId: string): Locator {
  return page.locator(`#shape\\:card-${instanceId}`);
}

function ghostLocator(page: Page, instanceId: string): Locator {
  return page.locator(`#shape\\:ghost-${instanceId}`);
}

async function commandZoneBox(page: Page, tableSlug: string, seatId: string) {
  const zone = page.locator(`[data-shape-id="shape:region-command-${tableSlug}-${seatId}"]`);
  await expect(zone).toBeAttached();
  const box = await zone.boundingBox();
  if (!box) throw new Error("no bounding box for command zone");
  return box;
}

/** Low on the playmat, clear of the title a marquee can't start on; `slot` keeps cards apart. */
async function battlefieldPoint(page: Page, tableSlug: string, slot = 0) {
  const library = page.locator(`[data-shape-id="shape:library-${tableSlug}-${SEAT}"]`);
  await expect(library).toBeAttached();
  const box = await library.boundingBox();
  if (!box) throw new Error("no bounding box for library");
  return { x: box.x - box.width * (1 + slot * 1.5), y: box.y + box.height * 1.5 };
}

/** Inside the zone, well away from where a lone commander's ghost sits. */
function offCentrePoint(box: { x: number; y: number; width: number; height: number }) {
  return { x: box.x + box.width * 0.12, y: box.y + box.height * 0.85 };
}

async function expectCovering(card: Locator, ghost: Locator) {
  await expect(async () => {
    const cardBox = await card.boundingBox();
    const ghostBox = await ghost.boundingBox();
    if (!cardBox || !ghostBox) throw new Error("missing bounding box");
    expect(Math.abs(cardBox.x - ghostBox.x)).toBeLessThan(1);
    expect(Math.abs(cardBox.y - ghostBox.y)).toBeLessThan(1);
    expect(Math.abs(cardBox.width - ghostBox.width)).toBeLessThan(1);
    expect(Math.abs(cardBox.height - ghostBox.height)).toBeLessThan(1);
  }).toPass({ timeout: 5000 });
}

async function expectCentredNear(card: Locator, point: { x: number; y: number }) {
  await expect(async () => {
    const actual = await center(card);
    expect(Math.abs(actual.x - point.x)).toBeLessThan(5);
    expect(Math.abs(actual.y - point.y)).toBeLessThan(5);
  }).toPass({ timeout: 5000 });
}

test("a tapped commander dropped off-centre in its command zone untaps onto its ghost, every time", async ({ page, baseURL }) => {
  const tableSlug = `verify-cmdr-snap-${Date.now()}`;
  const instanceId = randomUUID();
  await joinSeat(page, baseURL, tableSlug, SEAT, "Jess", { commanders: [commander(instanceId, "Kenrith")] });
  await openTable(page, tableSlug);

  const card = cardLocator(page, instanceId);
  const ghost = ghostLocator(page, instanceId);
  await expect(card).toBeAttached();
  await expect(ghost).toBeAttached();
  await zoomToFit(page);

  await dragCenterTo(page, card, await battlefieldPoint(page, tableSlug));
  await card.click();
  await expectTapped(page, instanceId, true);
  await page.waitForTimeout(600);

  await dragCenterTo(page, card, offCentrePoint(await commandZoneBox(page, tableSlug, SEAT)));
  expect(await runningAnimationDurations(page, instanceId)).toContain(500);
  await expectTapped(page, instanceId, false);
  await expectCovering(card, ghost);
  await page.waitForTimeout(600);

  await dragBy(page, card, 25, 10);
  await expectCovering(card, ghost);
  expect(await runningAnimationDurations(page, instanceId)).toEqual([]);
});

test("partner commanders dragged together each land on their own ghost", async ({ page, baseURL }) => {
  const tableSlug = `verify-cmdr-snap-partners-${Date.now()}`;
  const first = randomUUID();
  const second = randomUUID();
  await joinSeat(page, baseURL, tableSlug, SEAT, "Jess", {
    commanders: [commander(first, "Thrasios"), commander(second, "Tymna")],
  });
  await openTable(page, tableSlug);
  await expect(cardLocator(page, first)).toBeAttached();
  await expect(cardLocator(page, second)).toBeAttached();
  await zoomToFit(page);

  await dragCenterTo(page, cardLocator(page, first), await battlefieldPoint(page, tableSlug, 0));
  await dragCenterTo(page, cardLocator(page, second), await battlefieldPoint(page, tableSlug, 1));
  await marqueeSelect(page, [first, second]);

  await dragCenterTo(page, cardLocator(page, first), offCentrePoint(await commandZoneBox(page, tableSlug, SEAT)));

  await expectCovering(cardLocator(page, first), ghostLocator(page, first));
  await expectCovering(cardLocator(page, second), ghostLocator(page, second));
});

test("a non-commander dropped in the command zone stays where it was dropped", async ({ page, baseURL }) => {
  const tableSlug = `verify-cmdr-snap-noncmdr-${Date.now()}`;
  const instanceId = randomUUID();
  await joinSeat(page, baseURL, tableSlug, SEAT, "Jess", { commanders: [commander(randomUUID(), "Kenrith")] });
  await openTable(page, tableSlug);
  const card = await placeCard(page, baseURL, tableSlug, instanceId);
  await zoomToFit(page);

  const dropPoint = offCentrePoint(await commandZoneBox(page, tableSlug, SEAT));
  await dragCenterTo(page, card, dropPoint);

  await expectCentredNear(card, dropPoint);
});

test("another player's commander dropped in my command zone stays where it was dropped", async ({ page, baseURL }) => {
  const tableSlug = `verify-cmdr-snap-other-${Date.now()}`;
  const otherSeat = `other-seat-${Date.now()}`;
  const theirs = randomUUID();
  await joinSeat(page, baseURL, tableSlug, SEAT, "Jess", { commanders: [commander(randomUUID(), "Kenrith")] });
  await joinSeat(page, baseURL, tableSlug, otherSeat, "Other", { commanders: [commander(theirs, "Atraxa")] });
  await openTable(page, tableSlug);

  const card = cardLocator(page, theirs);
  await expect(card).toBeAttached();
  await zoomToFit(page);

  const dropPoint = offCentrePoint(await commandZoneBox(page, tableSlug, SEAT));
  await dragCenterTo(page, card, dropPoint);

  await expectCentredNear(card, dropPoint);
});

test("a commander dragged with a non-commander card doesn't snap", async ({ page, baseURL }) => {
  const tableSlug = `verify-cmdr-snap-mixed-${Date.now()}`;
  const instanceId = randomUUID();
  const companion = randomUUID();
  await joinSeat(page, baseURL, tableSlug, SEAT, "Jess", { commanders: [commander(instanceId, "Kenrith")] });
  await openTable(page, tableSlug);
  const card = cardLocator(page, instanceId);
  await expect(card).toBeAttached();
  const other = await placeCard(page, baseURL, tableSlug, companion);
  await zoomToFit(page);

  await dragCenterTo(page, card, await battlefieldPoint(page, tableSlug, 0));
  await dragCenterTo(page, other, await battlefieldPoint(page, tableSlug, 1));
  await marqueeSelect(page, [instanceId, companion]);

  const dropPoint = offCentrePoint(await commandZoneBox(page, tableSlug, SEAT));
  await dragCenterTo(page, card, dropPoint);

  await expectCentredNear(card, dropPoint);
});

test("a commander dropped in its zone sheds its counter, wherever its centre landed", async ({
  page,
  baseURL,
}) => {
  const tableSlug = `verify-cmdr-snap-counter-${Date.now()}`;
  const instanceId = randomUUID();
  await joinSeat(page, baseURL, tableSlug, SEAT, "Jess", { commanders: [commander(instanceId, "Kenrith")] });
  await openTable(page, tableSlug);
  const card = cardLocator(page, instanceId);
  const ghost = ghostLocator(page, instanceId);
  await expect(card).toBeAttached();
  await zoomToFit(page);

  await dragCenterTo(page, card, await battlefieldPoint(page, tableSlug));
  const cardBox = await card.boundingBox();
  if (!cardBox) throw new Error("missing bounding box");

  await page.getByTestId("tools.mtg-counter").click();
  await page.mouse.click(cardBox.x - cardBox.width, cardBox.y + cardBox.height / 2);
  await page.waitForTimeout(500);
  const counter = page.getByTestId("mtg-counter");
  await expect(counter).toHaveCount(1);
  await dragCenterTo(page, counter, { x: cardBox.x + cardBox.width / 2, y: cardBox.y + cardBox.height * 0.7 });

  const zone = await commandZoneBox(page, tableSlug, SEAT);
  await dragPointTo(
    page,
    { x: cardBox.x + cardBox.width / 2, y: cardBox.y + cardBox.height * 0.05 },
    { x: zone.x + zone.width * 0.25, y: zone.y + zone.height * 0.95 },
  );

  await expectCovering(card, ghost);
  await expect(async () => {
    const counterBox = await counter.boundingBox();
    const landed = await card.boundingBox();
    if (!counterBox || !landed) throw new Error("missing bounding box");
    const overlapsCard =
      counterBox.x < landed.x + landed.width &&
      counterBox.x + counterBox.width > landed.x &&
      counterBox.y < landed.y + landed.height &&
      counterBox.y + counterBox.height > landed.y;
    expect(overlapsCard).toBe(false);
  }).toPass({ timeout: 5000 });

  await page.waitForTimeout(300);
  const counterSpot = await center(counter);
  await dragCenterTo(page, card, await battlefieldPoint(page, tableSlug));
  await expectCentredNear(counter, counterSpot);
});

test("a face-down commander dropped in its zone turns face up", async ({ page, baseURL }) => {
  const tableSlug = `verify-cmdr-snap-facedown-${Date.now()}`;
  const instanceId = randomUUID();
  await joinSeat(page, baseURL, tableSlug, SEAT, "Jess", {
    cardBackImageUrl: CARD_BACK_IMAGE_URL,
    commanders: [commander(instanceId, "Kenrith")],
  });
  await openTable(page, tableSlug);
  const card = cardLocator(page, instanceId);
  await expect(card).toBeAttached();
  await zoomToFit(page);

  await dragCenterTo(page, card, await battlefieldPoint(page, tableSlug));
  await chooseFromCardMenu(page, card, "Turn face down");
  await expectShowingImage(card, CARD_BACK_IMAGE_URL);

  await dragCenterTo(page, card, offCentrePoint(await commandZoneBox(page, tableSlug, SEAT)));

  await expectCovering(card, ghostLocator(page, instanceId));
  await expectShowingImage(card, FRONT_IMAGE_URL);
});

test("a transformed commander dropped in its zone goes back to its front face", async ({ page, baseURL }) => {
  const tableSlug = `verify-cmdr-snap-back-${Date.now()}`;
  const instanceId = randomUUID();
  await joinSeat(page, baseURL, tableSlug, SEAT, "Jess", {
    commanders: [commander(instanceId, "Esika", BACK_IMAGE_URL)],
  });
  await openTable(page, tableSlug);
  const card = cardLocator(page, instanceId);
  await expect(card).toBeAttached();
  await zoomToFit(page);

  await dragCenterTo(page, card, await battlefieldPoint(page, tableSlug));
  await chooseFromCardMenu(page, card, "Transform");
  await expectShowingImage(card, BACK_IMAGE_URL);

  await dragCenterTo(page, card, offCentrePoint(await commandZoneBox(page, tableSlug, SEAT)));

  await expectCovering(card, ghostLocator(page, instanceId));
  await expectShowingImage(card, FRONT_IMAGE_URL);
});

test("an arrow-key nudge with the pointer parked in the command zone doesn't snap", async ({ page, baseURL }) => {
  const tableSlug = `verify-cmdr-snap-nudge-${Date.now()}`;
  const instanceId = randomUUID();
  await joinSeat(page, baseURL, tableSlug, SEAT, "Jess", { commanders: [commander(instanceId, "Kenrith")] });
  await openTable(page, tableSlug);
  const card = cardLocator(page, instanceId);
  await expect(card).toBeAttached();
  await zoomToFit(page);

  await dragCenterTo(page, card, await battlefieldPoint(page, tableSlug));
  const before = await center(card);

  const zone = await commandZoneBox(page, tableSlug, SEAT);
  const parked = offCentrePoint(zone);
  await page.mouse.move(parked.x, parked.y);
  await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(300);

  await expectCentredNear(card, before);
});
