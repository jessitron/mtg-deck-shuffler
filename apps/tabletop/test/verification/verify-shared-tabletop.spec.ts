import { test, expect, type Browser, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { cardPlayed, center, dragPointTo, joinSeat } from "./helpers";
import { graveyardBounds, libraryBounds, playmatBounds, type Bounds } from "../../src/server/cardLayout";

const SVG = (color: string) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="170" height="238"><rect width="170" height="238" fill="${color}"/></svg>`)}`;
const FRONT = SVG("teal");
const BACK = SVG("orange");
const [ANN, BO] = ["ann-1", "bo-1"];

let table: string;
test.beforeEach(async ({ page, baseURL }, { title }) => {
  table = `verify-shared-tabletop-${title.length}-${Date.now()}`;
  await joinSeat(page, baseURL, table, ANN, "Ann", { sleeveColor: "#336699" });
  await joinSeat(page, baseURL, table, BO, "Bo");
});

async function sitDown(browser: Browser, seatId?: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto(`/tt/${table}${seatId ? `?seat=${seatId}` : ""}`);
  await expect(page.locator('[data-zone="stack"]')).toBeVisible();
  return page;
}
async function play(page: Page, owner: string, payload: object = {}, name = "card.played") {
  const instanceId = randomUUID();
  const event = { ...cardPlayed(table, { cardName: "Delver", card: { cardDefinitionId: randomUUID(), instanceId }, owner, gameCardIndex: 3, frontImageUrl: FRONT, ...payload }), name };
  expect((await page.request.post(`/test/tables/${table}/cards`, { data: { ...event, initiator: { seatId: owner, playerName: owner } } })).status()).toBe(201);
  return instanceId;
}
const card = (page: Page, id: string) => page.locator(`[data-card="${id}"]`);
const zone = (page: Page, kind: string, seat: string) => page.locator(`[data-zone="${kind}"][data-seat="${seat}"]`);
const near = async (page: Page, id: string, spot: { x: number; y: number }) =>
  expect(async () => {
    const { x, y } = await center(card(page, id));
    expect(Math.hypot(x - spot.x, y - spot.y)).toBeLessThan(2);
  }).toPass({ timeout: 5_000 });

/** Where the card is drawn at every frame, until `stop`. */
async function watch(page: Page, id: string): Promise<{ stop(): Promise<Array<{ x: number; y: number }>> }> {
  await page.evaluate((id) => {
    const seen: Array<{ x: number; y: number }> = ((window as any).seen = []);
    const look = () => {
      const box = document.querySelector(`[data-card="${id}"]`)?.getBoundingClientRect();
      if (box) seen.push({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  }, id);
  return { stop: () => page.evaluate(() => (window as any).seen.splice(0)) };
}

test("one player drags a card: the other sees it move, and then land, and never jump back", async ({ browser }) => {
  const [ann, bo] = [await sitDown(browser, ANN), await sitDown(browser, BO)];
  const id = await play(ann, ANN);
  const other = await play(ann, ANN);
  await expect(card(bo, other)).toBeVisible();
  const start = await center(card(ann, id));
  const onTheMat = await center(zone(ann, "playmat", ANN));

  // The other card covers all but the left edge of this one.
  const grip = 16;
  await ann.mouse.move(start.x - grip, start.y);
  await ann.mouse.down();
  await ann.mouse.move(onTheMat.x - grip, onTheMat.y, { steps: 5 });
  await near(ann, id, onTheMat);
  await expect(zone(ann, "playmat", ANN)).toHaveAttribute("data-lit", "true");
  await near(bo, id, onTheMat);
  const depth = (held: string) => card(bo, held).evaluate((e) => Number(getComputedStyle(e).zIndex));
  expect(await depth(id), "a held card is above the rest").toBeGreaterThan(await depth(other));
  await expect(bo.getByTestId("cursor")).toHaveText("Ann");
  await expect(async () => {
    const { tip, box } = await bo.getByTestId("cursor").locator("path").evaluate((path: SVGPathElement) => {
      const { x, y } = path.getPointAtLength(0).matrixTransform(path.getScreenCTM()!);
      const { left, right, top, bottom } = path.getBoundingClientRect();
      return { tip: { x, y }, box: { left, right, top, bottom } };
    });
    expect(Math.hypot(tip.x - (onTheMat.x - grip), tip.y - onTheMat.y), "the fingertip is where Ann points").toBeLessThan(2);
    expect(box.right - tip.x, "the hand reaches in from the left").toBeLessThan(tip.x - box.left);
    expect(box.bottom - tip.y, "the hand reaches in from above").toBeLessThan(tip.y - box.top);
  }).toPass({ timeout: 5_000 });

  const watching = await watch(bo, id);
  await ann.mouse.up();
  await expect(zone(ann, "playmat", ANN)).not.toHaveAttribute("data-lit");
  await bo.waitForTimeout(500);
  const seen = await watching.stop();
  expect(seen.length).toBeGreaterThan(5);
  expect(seen.filter(({ x, y }) => Math.hypot(x - onTheMat.x, y - onTheMat.y) > 2), "the card never jumps").toEqual([]);
  await near(bo, id, onTheMat);
  await near(ann, id, onTheMat);
  await expect(zone(ann, "playmat", ANN)).not.toHaveAttribute("data-lit");
});

test("a card dropped on its owner's library goes back, for everyone", async ({ browser }) => {
  const [ann, bo] = [await sitDown(browser, ANN), await sitDown(browser, BO)];
  const id = await play(ann, ANN);
  const start = await center(card(bo, id));
  const library = await center(zone(bo, "library", ANN));
  await bo.mouse.move(start.x, start.y);
  await bo.mouse.down();
  await bo.mouse.move(library.x, library.y, { steps: 5 });
  await expect(bo.getByTestId("portal")).toBeVisible();
  await bo.mouse.up();
  await expect(card(bo, id)).toHaveCount(0);
  await expect(card(ann, id)).toHaveCount(0);
});

test("the pointer decides the zone: held by its corner over the graveyard's edge, a card is in the graveyard", async ({ browser }) => {
  const ann = await sitDown(browser, ANN);
  const id = await play(ann, ANN);
  const box = (await card(ann, id).boundingBox())!;
  const graveyard = (await zone(ann, "graveyard", ANN).boundingBox())!;
  const corner = { x: box.x + box.width - 3, y: box.y + 5 };
  await ann.mouse.move(corner.x, corner.y);
  await ann.mouse.down();
  const pointer = { x: graveyard.x + 4, y: graveyard.y + graveyard.height / 2 };
  await ann.mouse.move(pointer.x, pointer.y, { steps: 5 });
  await expect(zone(ann, "graveyard", ANN)).toHaveAttribute("data-lit", "true");
  await ann.mouse.up();
  const middle = { x: pointer.x + box.width / 2 - (corner.x - box.x), y: pointer.y + box.height / 2 - (corner.y - box.y) };
  expect(middle.x, "the card's middle is outside").toBeLessThan(graveyard.x - 5);
  await near(ann, id, middle);

  const heard = async () => (await (await ann.request.get(`${process.env.SPINE_URL}/tables/${table}/events`)).json()).filter((e: any) => e.name === "card.moved");
  await expect(async () => expect((await heard()).map((e: any) => e.payload.to.zone)).toEqual([{ kind: "graveyard", seat: ANN }])).toPass({ timeout: 5_000 });
});

test("a tab keeps its seat over a reload, out of the address, and a copied address only watches", async ({ browser }) => {
  const ann = await sitDown(browser, ANN);
  expect(ann.url()).not.toContain("seat");
  await ann.reload();
  const id = await play(ann, ANN);
  await expect(card(ann, id)).toBeVisible();
  await expect(ann.getByTestId("table-status")).toHaveCount(0);

  const visitor = await sitDown(browser);
  await expect(visitor.getByTestId("table-status")).toContainText("watching");
  const start = await center(card(visitor, id));
  await dragPointTo(visitor, start, { x: start.x + 200, y: start.y });
  await near(visitor, id, start);

  await dragPointTo(ann, start, { x: start.x + 90, y: start.y - 40 });
  await near(visitor, id, { x: start.x + 90, y: start.y - 40 });
});

test("Escape and a click leave a card where it was", async ({ browser }) => {
  const [ann, bo] = [await sitDown(browser, ANN), await sitDown(browser, BO)];
  const id = await play(ann, ANN);
  const start = await center(card(ann, id));
  await ann.mouse.move(start.x, start.y);
  await ann.mouse.down();
  await ann.mouse.move(start.x + 100, start.y, { steps: 3 });
  await near(bo, id, { x: start.x + 100, y: start.y });
  await ann.keyboard.press("Escape");
  await near(ann, id, start);
  await near(bo, id, start);
  await ann.mouse.up();
  await near(ann, id, start);
  await ann.mouse.click(start.x + 2, start.y);
  await near(ann, id, start);
});

/** Counts the tap swings each card's picture plays, from now on. */
async function countSwings(page: Page) {
  await page.evaluate(() => {
    const swings: Record<string, number[]> = ((window as any).swings = {});
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (keyframes, options) {
      const id = this.closest("[data-card]")?.getAttribute("data-card");
      if (id) (swings[id] ??= []).push((options as KeyframeAnimationOptions).duration as number);
      return animate.call(this, keyframes, options);
    };
  });
  return (id: string) => page.evaluate((id) => (window as any).swings[id] ?? [], id) as Promise<number[]>;
}
const isTapped = async (page: Page, id: string) => {
  const { width, height } = (await card(page, id).boundingBox())!;
  return width > height;
};
const expectTapped = (page: Page, id: string, tapped: boolean) => expect.poll(() => isTapped(page, id), { timeout: 5_000 }).toBe(tapped);
const depth = (page: Page, id: string) => card(page, id).evaluate((e) => Number(getComputedStyle(e).zIndex));
const heardBySpine = async (page: Page) => (await (await page.request.get(`${process.env.SPINE_URL}/tables/${table}/events`)).json()).map((e: any) => `${e.initiator.playerName} ${e.name}`);

test("a click taps a card for everyone, with one swing each, and another untaps it; a drag does neither", async ({ browser }) => {
  const [ann, bo] = [await sitDown(browser, ANN), await sitDown(browser, BO)];
  const id = await play(ann, ANN);
  await expect(card(bo, id)).toBeVisible();
  const swings = [await countSwings(ann), await countSwings(bo)];
  const at = await center(card(ann, id));

  await bo.mouse.click(at.x, at.y);
  for (const page of [ann, bo]) await expectTapped(page, id, true);
  await ann.waitForTimeout(600);
  for (const count of swings) expect(await count(id)).toEqual([500]);
  await near(ann, id, at);

  // Held by its far right edge, outside where the upright card was.
  const { width } = (await card(ann, id).boundingBox())!;
  const grip = { x: at.x + width / 2 - 2, y: at.y };
  await dragPointTo(ann, grip, { x: grip.x + 150, y: grip.y - 40 });
  const moved = { x: at.x + 150, y: at.y - 40 };
  for (const page of [ann, bo]) {
    await near(page, id, moved);
    expect(await isTapped(page, id)).toBe(true);
  }

  await ann.mouse.click(moved.x, moved.y);
  for (const page of [ann, bo]) await expectTapped(page, id, false);
  await ann.waitForTimeout(600);
  for (const count of swings) expect(await count(id)).toEqual([500, 500]);
  await expect.poll(() => heardBySpine(ann)).toEqual(["Bo card.tapped", "Ann card.moved", "Ann card.untapped"]);
});

test("a tapped card swings from where it was, about its middle, and is clicked where it will be", async ({ browser }) => {
  const ann = await sitDown(browser, ANN);
  const id = await play(ann, ANN);
  const at = await center(card(ann, id));
  await ann.mouse.click(at.x, at.y);
  const drawn = (progress: number) =>
    card(ann, id).evaluate((e, progress) => {
      const picture = e.firstElementChild!;
      const [swing] = picture.getAnimations();
      swing.pause();
      swing.currentTime = progress * 500;
      const { x, y, width, height } = picture.getBoundingClientRect();
      return { x: x + width / 2, y: y + height / 2, width, height };
    }, progress);
  const start = await drawn(0);
  expect(start.width, "upright at first").toBeLessThan(start.height);
  for (const progress of [0, 0.3, 0.7]) {
    const { x, y } = await drawn(progress);
    expect(Math.hypot(x - at.x, y - at.y)).toBeLessThan(0.5);
  }
  await drawn(0);
  const under = (point: { x: number; y: number }) => ann.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest("[data-card]")?.getAttribute("data-card") ?? null, point);
  const box = (await card(ann, id).boundingBox())!;
  expect(await under({ x: box.x + 2, y: at.y })).toBe(id);
  expect(await under({ x: at.x, y: box.y - 3 }), "the upright picture is still there").toBeNull();
});

test("a card that's tapped when a player joins doesn't swing", async ({ browser }) => {
  const ann = await sitDown(browser, ANN);
  const id = await play(ann, ANN);
  const at = await center(card(ann, id));
  await ann.mouse.click(at.x, at.y);
  await expectTapped(ann, id, true);
  await expect.poll(() => heardBySpine(ann)).toEqual(["Ann card.tapped"]);
  await ann.reload();
  await expectTapped(ann, id, true);
  expect(await card(ann, id).evaluate((e) => e.getAnimations({ subtree: true }).length)).toBe(0);
});

test("a card that someone holds can be tapped, in their hand", async ({ browser }) => {
  const [ann, bo] = [await sitDown(browser, ANN), await sitDown(browser, BO)];
  const id = await play(ann, ANN);
  const start = await center(card(ann, id));
  await ann.mouse.move(start.x, start.y);
  await ann.mouse.down();
  await ann.mouse.move(start.x + 200, start.y, { steps: 3 });
  const held = { x: start.x + 200, y: start.y };
  await near(bo, id, held);
  await bo.mouse.click(held.x + 3, held.y);
  for (const page of [ann, bo]) {
    await expectTapped(page, id, true);
    await near(page, id, held);
  }
  await ann.mouse.up();
  for (const page of [ann, bo]) {
    await near(page, id, held);
    expect(await isTapped(page, id)).toBe(true);
  }
});

test("a click in a graveyard brings a card to the front for everyone, and doesn't tap it", async ({ browser }) => {
  const [ann, bo] = [await sitDown(browser, ANN), await sitDown(browser, BO)];
  const bottom = await play(ann, ANN, {}, "card.discarded");
  const top = await play(ann, ANN, {}, "card.discarded");
  await expect(card(bo, top)).toBeVisible();
  const swings = await countSwings(bo);
  // From the whole table, the strip of the card beneath is a pixel wide.
  const pile = await center(card(bo, bottom));
  await bo.mouse.move(pile.x, pile.y);
  await bo.keyboard.down("Control");
  for (let i = 0; i < 6; i++) await bo.mouse.wheel(0, -25);
  await bo.keyboard.up("Control");
  await expect.poll(async () => (await card(bo, top).boundingBox())!.x - (await card(bo, bottom).boundingBox())!.x).toBeGreaterThan(4);
  const strip = (await card(bo, bottom).boundingBox())!;
  const topBox = (await card(bo, top).boundingBox())!;
  expect(topBox.x, "the bottom card's left edge shows").toBeGreaterThan(strip.x);
  const edge = { x: (strip.x + topBox.x) / 2, y: strip.y + strip.height / 2 };
  await bo.mouse.click(edge.x, edge.y);
  for (const page of [ann, bo]) await expect.poll(async () => (await depth(page, bottom)) > (await depth(page, top))).toBe(true);
  await bo.mouse.click(edge.x, edge.y);
  await bo.waitForTimeout(300);
  for (const page of [ann, bo]) for (const id of [bottom, top]) expect(await isTapped(page, id)).toBe(false);
  expect(await swings(bottom)).toEqual([]);
  expect(await heardBySpine(ann), "the second click changed nothing").toEqual(["Bo card.brought-to-front"]);
});

test("a visitor's click does nothing", async ({ browser }) => {
  const [ann, visitor] = [await sitDown(browser, ANN), await sitDown(browser)];
  const id = await play(ann, ANN);
  await expect(card(visitor, id)).toBeVisible();
  const at = await center(card(visitor, id));
  await visitor.mouse.click(at.x, at.y);
  await visitor.waitForTimeout(300);
  for (const page of [ann, visitor]) expect(await isTapped(page, id)).toBe(false);
});

test("a player who leaves mid-drag puts the card back, and another can take it out of their hand", async ({ browser }) => {
  const [ann, bo] = [await sitDown(browser, ANN), await sitDown(browser, BO)];
  const id = await play(ann, ANN);
  const start = await center(card(ann, id));
  await ann.mouse.move(start.x, start.y);
  await ann.mouse.down();
  await ann.mouse.move(start.x + 200, start.y, { steps: 3 });
  await near(bo, id, { x: start.x + 200, y: start.y });

  await bo.mouse.move(start.x + 204, start.y);
  await bo.mouse.down();
  await bo.mouse.move(start.x + 254, start.y, { steps: 3 });
  await near(bo, id, { x: start.x + 250, y: start.y });
  await bo.keyboard.press("Escape");
  await bo.mouse.up();
  await near(bo, id, { x: start.x + 200, y: start.y });

  await ann.close();
  await near(bo, id, start);
});

test("a card taken back while it's held just goes, and the next one can be dragged", async ({ browser }) => {
  const ann = await sitDown(browser, ANN);
  const id = await play(ann, ANN);
  const other = await play(ann, ANN);
  const start = await center(card(ann, id));
  await ann.mouse.move(start.x - 8, start.y);
  await ann.mouse.down();
  await ann.mouse.move(start.x - 200, start.y, { steps: 3 });
  const returned = { ...cardPlayed(table), name: "card.returned", payload: { card: { cardDefinitionId: randomUUID(), instanceId: id }, gameCardIndex: 3, seat: ANN } };
  await ann.request.post(`/test/tables/${table}/cards/remove`, { data: returned });
  await expect(card(ann, id)).toHaveCount(0);
  await ann.mouse.up();
  const from = await center(card(ann, other));
  await dragPointTo(ann, from, { x: from.x + 60, y: from.y });
  await near(ann, other, { x: from.x + 60, y: from.y });
});

test("both players see the same side of a card, before and after a drag", async ({ browser }) => {
  const [ann, bo] = [await sitDown(browser, ANN), await sitDown(browser, BO)];
  const backUp = await play(ann, BO, { face: "back", backImageUrl: BACK });
  const faceDown = await play(ann, ANN, { face: "back", backImageUrl: BACK }, "card.played-face-down");
  const looksRight = async () => {
    for (const page of [ann, bo]) {
      await expect(card(page, backUp).locator("img")).toHaveAttribute("src", BACK);
      await expect(card(page, faceDown).locator("img")).toHaveCount(0);
      await expect(card(page, faceDown).getByTestId("card-back")).toHaveCSS("background-color", "rgb(51, 102, 153)");
    }
  };
  await looksRight();
  for (const id of [backUp, faceDown]) {
    const from = await center(card(ann, id));
    await dragPointTo(ann, from, { x: from.x + 70, y: from.y });
    await near(bo, id, { x: from.x + 70, y: from.y });
  }
  await looksRight();
});

test("the zones are where today's table has them, and the wheel zooms and pans", async ({ browser }) => {
  const ann = await sitDown(browser, ANN);
  const drawn = async (kind: string) => (await zone(ann, kind, ANN).boundingBox())!;
  const looksLike = async (bounds: Bounds, box: Bounds | { width: number; height: number }) => expect((box as any).width / (box as any).height).toBeCloseTo(bounds.w / bounds.h, 1);
  await looksLike(playmatBounds(0), await drawn("playmat"));
  await looksLike(libraryBounds(0), await drawn("library"));
  await looksLike(graveyardBounds(0), await drawn("graveyard"));

  const before = await drawn("playmat");
  await ann.mouse.move(640, 360);
  await ann.keyboard.down("Control");
  await ann.mouse.wheel(0, -25);
  await ann.keyboard.up("Control");
  await expect(async () => expect((await drawn("playmat")).width).toBeGreaterThan(before.width * 1.2)).toPass();
  const zoomed = await drawn("playmat");
  await ann.mouse.wheel(0, 50);
  await expect(async () => expect((await drawn("playmat")).y).toBeCloseTo(zoomed.y - 50, 0)).toPass();
});

test("the table is wood, and its grain pans and zooms with what lies on it", async ({ browser }) => {
  const ann = await sitDown(browser, ANN);
  const surface = ann.getByTestId("table");
  const mat = async () => (await zone(ann, "playmat", ANN).boundingBox())!;
  await expect(surface).toHaveCSS("background-image", /url\("blob:/);
  /** Where the playmat lies, measured in tiles of wood. */
  const onTheWood = async () => {
    const [[left, top], [w, h]] = await surface.evaluate((e) => {
      const { backgroundPosition, backgroundSize } = getComputedStyle(e);
      return [backgroundPosition, backgroundSize].map((css) => css.split(" ").map(parseFloat));
    });
    const { x, y, width } = await mat();
    return { x: (x - left) / w, y: (y - top) / h, width: width / w };
  };
  const [before, { y, width }] = [await onTheWood(), await mat()];
  const staysOnTheWood = async () => {
    const now = await onTheWood();
    for (const key of ["x", "y", "width"] as const) expect(now[key], key).toBeCloseTo(before[key], 3);
  };

  await ann.mouse.move(640, 360);
  await ann.mouse.wheel(30, 50);
  await expect(async () => expect((await mat()).y).toBeCloseTo(y - 50, 0)).toPass();
  await staysOnTheWood();
  await ann.keyboard.down("Control");
  await ann.mouse.wheel(0, -25);
  await ann.keyboard.up("Control");
  await expect(async () => expect((await mat()).width).toBeGreaterThan(width * 1.2)).toPass();
  await staysOnTheWood();
});

test("the tldraw page still serves its own copy of the same table", async ({ page }) => {
  await page.goto(`/t/${table}?seat=${ANN}`);
  await expect(page.locator(".tl-canvas")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("table")).toHaveCount(0);
});
