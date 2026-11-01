import { test, expect, Browser, Page, Locator } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { openTable, placeCard, zoomToFit, center, dragCenterTo, runningAnimationDurations } from "./helpers";

test("tapping a card plays a 0.5s rotation catch-up animation", async ({ page, baseURL }) => {
  const tableSlug = `verify-tap-anim-${Date.now()}`;
  await openTable(page, tableSlug);

  const instanceId = randomUUID();
  const card = await placeCard(page, baseURL, tableSlug, instanceId);

  await card.click();
  const durations = await runningAnimationDurations(page, instanceId);
  expect(durations).toContain(500);

  await page.waitForTimeout(600);
  await card.click();
  const untapDurations = await runningAnimationDurations(page, instanceId);
  expect(untapDurations).toContain(500);
});

test("a card arriving already-tapped does not animate on mount", async ({ page, baseURL }) => {
  const tableSlug = `verify-tap-mount-${Date.now()}`;
  await openTable(page, tableSlug);

  const instanceId = randomUUID();
  const card = await placeCard(page, baseURL, tableSlug, instanceId);

  await card.click();
  await expect(async () => {
    expect(await runningAnimationDurations(page, instanceId)).toHaveLength(0);
  }).toPass({ timeout: 3000 });

  await page.reload();
  await expect(page.locator(`#shape\\:card-${instanceId}`)).toBeAttached({ timeout: 15000 });
  expect(await runningAnimationDurations(page, instanceId)).toHaveLength(0);
});

async function runningAnimationDurationsFor(locator: Locator): Promise<number[]> {
  return locator.evaluate((el) => {
    const container = el.closest(".tl-image-container");
    if (!container) return [];
    return container
      .getAnimations()
      .filter((a) => a.playState === "running")
      .map((a) => Number((a.effect as KeyframeEffect | null)?.getTiming().duration ?? 0));
  });
}

/** Create a blank counter via the toolbar tool, clicking at the given screen point. */
async function createCounter(page: Page, at: { x: number; y: number }) {
  await page.getByTestId("tools.mtg-counter").click();
  await page.mouse.click(at.x, at.y);
  await page.waitForTimeout(500);
}

async function topGrip(card: Locator): Promise<{ x: number; y: number }> {
  const box = await card.boundingBox();
  if (!box) throw new Error("missing bounding box");
  return { x: box.x + box.width / 2, y: box.y + box.height * 0.12 };
}

test("a counter riding a tapped card animates along with it", async ({ page, baseURL }) => {
  const tableSlug = `verify-tap-anim-counter-${Date.now()}`;
  await openTable(page, tableSlug);

  const instanceId = randomUUID();
  const card = await placeCard(page, baseURL, tableSlug, instanceId);
  await zoomToFit(page);

  const cardCenter = await center(card);
  await createCounter(page, { x: cardCenter.x + 300, y: cardCenter.y });
  const counter = page.getByTestId("mtg-counter");
  await expect(counter).toHaveCount(1);

  const cardBox = await card.boundingBox();
  if (!cardBox) throw new Error("missing card box");
  await dragCenterTo(page, counter, { x: cardCenter.x, y: cardBox.y + cardBox.height * 0.7 });

  // Attaching itself must not animate — only an actual tap should.
  expect(await runningAnimationDurationsFor(counter)).toHaveLength(0);

  const grip = await topGrip(card);
  await page.mouse.click(grip.x, grip.y);
  const durations = await runningAnimationDurationsFor(counter);
  expect(durations).toContain(500);

  // Untap animates the counter too.
  await page.waitForTimeout(600);
  await page.mouse.click(grip.x, grip.y);
  const untapDurations = await runningAnimationDurationsFor(counter);
  expect(untapDurations).toContain(500);
});

type Point = { x: number; y: number };

/**
 * Freezes the tap animation at `progress` (0 to 1 of its duration), so the reading doesn't race
 * the clock. Returns how far the counter sits from the spot a rigid swing would put it, and how
 * far its angle lags the card's. `restOffset` is the counter's offset from the card's center and
 * `restAngle` the card's angle, both read before the swing started.
 */
async function pinningErrorAt(card: Locator, counter: Locator, restOffset: Point, restAngle: number, progress: number) {
  return card.evaluate(
    async (cardEl, { restOffset, restAngle, progress, counterId }) => {
      const counterEl = document.querySelector(`[data-testid="${counterId}"]`);
      const cardFace = cardEl.querySelector(".tl-image-container");
      const rideAlong = counterEl?.closest(".tl-image-container");
      if (!counterEl || !cardFace || !rideAlong) throw new Error("missing card or counter element");

      for (let frame = 0; frame < 60 && rideAlong.getAnimations().length === 0; frame++) {
        await new Promise(requestAnimationFrame);
      }
      const animations = [...cardFace.getAnimations(), ...rideAlong.getAnimations()];
      if (animations.length !== 2) throw new Error(`expected 2 running animations, got ${animations.length}`);
      await Promise.all(animations.map((animation) => animation.ready));
      const [cardStart, counterStart] = animations.map((animation) => Number(animation.startTime));
      const startGapMs = Math.abs(cardStart - counterStart);
      for (const animation of animations) {
        animation.pause();
        animation.currentTime = 500 * progress;
      }

      const angleOf = (el: Element) => {
        const matrix = new DOMMatrix(getComputedStyle(el).transform);
        return Math.atan2(matrix.b, matrix.a);
      };
      const centerOf = (el: Element) => {
        const box = el.getBoundingClientRect();
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      };
      const shapeOf = (el: Element) => el.closest(".tl-shape")!;

      const cardAngle = angleOf(shapeOf(cardFace)) + angleOf(cardFace);
      const counterAngle = angleOf(shapeOf(rideAlong)) + angleOf(rideAlong);
      const swing = cardAngle - restAngle;
      const cardCenter = centerOf(cardFace);
      const counterCenter = centerOf(counterEl);
      const expected = {
        x: cardCenter.x + restOffset.x * Math.cos(swing) - restOffset.y * Math.sin(swing),
        y: cardCenter.y + restOffset.x * Math.sin(swing) + restOffset.y * Math.cos(swing),
      };
      const lag = cardAngle - counterAngle;
      return {
        startGapMs,
        px: Math.hypot(counterCenter.x - expected.x, counterCenter.y - expected.y),
        degrees: (Math.abs(Math.atan2(Math.sin(lag), Math.cos(lag))) * 180) / Math.PI,
      };
    },
    { restOffset, restAngle, progress, counterId: await counter.getAttribute("data-testid") },
  );
}

async function finishAnimations(card: Locator, counter: Locator) {
  for (const shape of [card, counter]) {
    await shape.evaluate((el) => {
      el.closest(".tl-shape")
        ?.querySelector(".tl-image-container")
        ?.getAnimations()
        .forEach((animation) => animation.finish());
    });
  }
}

async function restingPose(card: Locator, counter: Locator) {
  const cardCenter = await center(card);
  const counterCenter = await center(counter);
  const angle = await card.evaluate((el) => {
    const matrix = new DOMMatrix(getComputedStyle(el.closest(".tl-shape")!).transform);
    return Math.atan2(matrix.b, matrix.a);
  });
  return { offset: { x: counterCenter.x - cardCenter.x, y: counterCenter.y - cardCenter.y }, angle };
}

test("a hosted counter stays pinned to its spot on the card through the whole swing", async ({ page, baseURL }) => {
  const tableSlug = `verify-tap-anim-pinned-${Date.now()}`;
  await openTable(page, tableSlug);

  const instanceId = randomUUID();
  const card = await placeCard(page, baseURL, tableSlug, instanceId);
  await zoomToFit(page);

  const cardCenter = await center(card);
  await createCounter(page, { x: cardCenter.x + 300, y: cardCenter.y });
  const counter = page.getByTestId("mtg-counter");
  await expect(counter).toHaveCount(1);

  const cardBox = await card.boundingBox();
  if (!cardBox) throw new Error("missing card box");
  await dragCenterTo(page, counter, { x: cardBox.x + cardBox.width * 0.75, y: cardBox.y + cardBox.height * 0.7 });

  const grip = await topGrip(card);
  for (const clickAt of [grip, { x: cardCenter.x + cardBox.height * 0.3, y: cardCenter.y }]) {
    const rest = await restingPose(card, counter);
    await page.mouse.click(clickAt.x, clickAt.y);
    for (const progress of [0, 0.15, 0.5]) {
      const error = await pinningErrorAt(card, counter, rest.offset, rest.angle, progress);
      if (progress === 0) expect(error.startGapMs, "card and counter start together").toBe(0);
      expect(error.px, `position at ${progress}`).toBeLessThan(1.5);
      expect(error.degrees, `angle at ${progress}`).toBeLessThan(1);
    }
    await finishAnimations(card, counter);
  }
});

for (const newHostTapped of [true, false]) {
  const newHost = newHostTapped ? "tapped" : "untapped";
  test(`a counter dragged straight onto a ${newHost} card swings only when that card taps`, async ({ page, baseURL }) => {
    const tableSlug = `verify-tap-anim-host-swap-${newHost}-${Date.now()}`;
    await openTable(page, tableSlug);

    const oldHostCard = await placeCard(page, baseURL, tableSlug, randomUUID());
    const newHostCard = await placeCard(page, baseURL, tableSlug, randomUUID());
    await zoomToFit(page);

    // The cards overlap so the drag never crosses open table, which would unhost the counter on the way.
    const oldHostCenter = await center(oldHostCard);
    const oldHostBox = await oldHostCard.boundingBox();
    if (!oldHostBox) throw new Error("missing card box");
    await dragCenterTo(page, newHostCard, { x: oldHostCenter.x + oldHostBox.width * 0.9, y: oldHostCenter.y });
    await oldHostCard.evaluate(() => new Promise(requestAnimationFrame));
    const newHostCenter = await center(newHostCard);
    if (newHostTapped) await clickToTap(page, newHostCard);

    await createCounter(page, { x: oldHostCenter.x, y: oldHostCenter.y + oldHostBox.height });
    const counter = page.getByTestId("mtg-counter");
    await expect(counter).toHaveCount(1);
    await dragCenterTo(page, counter, { x: oldHostCenter.x - oldHostBox.width * 0.3, y: oldHostCenter.y });

    await countCounterSwings(page);
    await dragCenterTo(page, counter, newHostCenter);
    expect(await counterSwings(page)).toBe(0);

    await clickToTap(page, newHostCard);
    await expect.poll(() => counterSwings(page)).toBe(1);
  });
}

async function clickToTap(page: Page, card: Locator) {
  const grip = await topGrip(card);
  await page.mouse.click(grip.x, grip.y);
  await page.waitForTimeout(600);
}

type SwingCounting = { counterSwings: number };

async function countCounterSwings(page: Page) {
  await page.evaluate(() => {
    const animate = Element.prototype.animate;
    (window as unknown as SwingCounting).counterSwings = 0;
    Element.prototype.animate = function (...args: Parameters<Element["animate"]>) {
      if (this.querySelector('[data-testid="mtg-counter"]')) (window as unknown as SwingCounting).counterSwings++;
      return animate.apply(this, args);
    };
  });
}

function counterSwings(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as SwingCounting).counterSwings);
}

test("a remote peer sees the tap animation when the prop syncs in", async ({ browser, baseURL }) => {
  const tableSlug = `verify-tap-remote-${Date.now()}`;

  async function openTableInNewContext(b: Browser) {
    const context = await b.newContext();
    const page = await context.newPage();
    await openTable(page, tableSlug);
    return { context, page };
  }

  const alice = await openTableInNewContext(browser);
  const bob = await openTableInNewContext(browser);

  const instanceId = randomUUID();
  const card = await placeCard(alice.page, baseURL, tableSlug, instanceId);
  await expect(bob.page.locator(`#shape\\:card-${instanceId}`)).toBeAttached({ timeout: 10000 });

  await card.click();

  // The prop change syncs to Bob and triggers the same catch-up there.
  await expect(async () => {
    expect(await runningAnimationDurations(bob.page, instanceId)).toContain(500);
  }).toPass({ timeout: 3000 });

  await alice.context.close();
  await bob.context.close();
});
