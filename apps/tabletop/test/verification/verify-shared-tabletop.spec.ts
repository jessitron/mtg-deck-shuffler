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

async function sitDown(browser: Browser, seatId?: string, prepare: (page: Page) => Promise<unknown> = async () => {}): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await prepare(page);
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

const spineAnswers = async (page: Page, status: number) => expect((await page.request.put(`${process.env.SPINE_URL}/tables/${table}/status`, { data: { status } })).ok()).toBe(true);
const departing = (page: Page) => page.locator("[data-departing]");
const LATE = "Ann's hand is slippery rn. Struggling to move the card to it. It'll show up above the hand.";
const LOG_IS_LATE = "The game's log is out of breath rn. It'll catch up. Everyone here sees every move.";

/** Keeps every animation the page starts from a script, whatever becomes of its element. */
async function keepAnimations(page: Page, when: "from now" | "from its load" = "from now") {
  const keep = () => {
    const kept: Animation[] = ((window as any).kept = []);
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (...args) {
      const animation = animate.apply(this, args);
      kept.push(animation);
      return animation;
    };
  };
  await (when === "from now" ? page.evaluate(keep) : page.addInitScript(keep));
  return {
    waysIn: () => page.evaluate(() => (window as any).kept.filter((a: Animation) => ((a.effect as KeyframeEffect).target as Element)?.matches("[data-way-in]")).length as number),
    /** Where the card is drawn at this moment of its way in, turning aside. */
    at: (ms: number) =>
      page.evaluate((ms) => {
        const way: Animation = (window as any).kept.find((a: Animation) => ((a.effect as KeyframeEffect).target as Element)?.matches("[data-way-in]"));
        const el = (way.effect as KeyframeEffect).target as Element;
        way.pause();
        way.currentTime = ms;
        const { x, y, width, height } = el.getBoundingClientRect();
        const seen = { x: x + width / 2, y: y + height / 2, isSideways: width > height };
        way.finish();
        return seen;
      }, ms),
  };
}

async function returnCard(page: Page, id: string, library: { x: number; y: number }) {
  await dragPointTo(page, await center(card(page, id)), library);
}

test("a returned card swirls into its library once for everyone, and is gone when the Spine has heard", async ({ browser }) => {
  const [ann, bo] = [await sitDown(browser, ANN), await sitDown(browser, BO)];
  const id = await play(ann, ANN);
  await expect(card(bo, id)).toBeVisible();
  const kept = [await keepAnimations(ann), await keepAnimations(bo)];
  await returnCard(ann, id, await center(zone(ann, "library", ANN)));
  await expect.poll(() => heardBySpine(ann)).toEqual(["Ann card.returned"]);
  for (const page of [ann, bo]) {
    await expect(departing(page)).toHaveCount(0);
    await expect(page.getByTestId("departing-portal")).toHaveCount(0);
    await expect(card(page, id)).toHaveCount(0);
  }
  for (const { waysIn } of kept) expect(await waysIn()).toBe(1);
});

test("while the Spine is away, a returned card turns in its library, out of reach, and everyone is told", async ({ browser }) => {
  const [ann, bo] = [await sitDown(browser, ANN), await sitDown(browser, BO)];
  const id = await play(ann, ANN);
  const library = await center(zone(ann, "library", ANN));
  const at = await center(card(ann, id));
  await ann.mouse.click(at.x, at.y);
  await expectTapped(bo, id, true);
  await spineAnswers(ann, 503);
  const kept = [await keepAnimations(ann), await keepAnimations(bo)];
  await returnCard(ann, id, { x: library.x + 8, y: library.y + 5 });
  for (const page of [ann, bo]) await expect(departing(page)).toHaveCount(1);
  for (const { at: moment } of kept) {
    const [start, end] = [await moment(0), await moment(499.9)];
    expect(start.isSideways, "it starts turned as it lay").toBe(true);
    expect(Math.hypot(start.x - library.x - 8, start.y - library.y - 5), "where it was let go").toBeLessThan(2);
    expect(end.isSideways).toBe(false);
    expect(Math.hypot(end.x - library.x, end.y - library.y), "in the library").toBeLessThan(1);
  }

  let joined: Awaited<ReturnType<typeof keepAnimations>>;
  const visitor = await sitDown(browser, undefined, async (page) => (joined = await keepAnimations(page, "from its load")));
  for (const page of [ann, bo, visitor]) {
    await expect(departing(page)).toHaveCount(1);
    await expect(page.getByTestId("table-status")).toHaveText(LATE, { timeout: 8_000 });
    await expect(page.getByTestId("table-status")).toHaveCount(1);
    expect(await departing(page).locator("[data-turning]").evaluate((e) => e.getAnimations().map((a) => a.playState))).toEqual(["running"]);
  }
  expect(await joined!.waysIn()).toBe(0);

  await dragPointTo(bo, library, { x: library.x - 200, y: library.y - 100 });
  await bo.mouse.click(library.x, library.y, { button: "right" });
  await expect(menu(bo)).toHaveCount(0);
  await expect(departing(bo)).toHaveCount(1);

  await spineAnswers(ann, 201);
  for (const page of [ann, bo, visitor]) {
    await expect(departing(page)).toHaveCount(0, { timeout: 8_000 });
    await expect(page.getByText(LATE)).toHaveCount(0);
    await expect(page.getByTestId("departing-portal")).toHaveCount(0);
  }
  expect((await heardBySpine(ann)).filter((e: string) => e.endsWith("returned"))).toEqual(["Ann card.returned"]);
});

test("when only taps and moves wait for the Spine, everyone is told that, and not about a card", async ({ browser }) => {
  const [ann, bo] = [await sitDown(browser, ANN), await sitDown(browser, BO)];
  const id = await play(ann, ANN);
  await spineAnswers(ann, 503);
  const at = await center(card(ann, id));
  await ann.mouse.click(at.x, at.y);
  for (const page of [ann, bo]) await expect(page.getByTestId("table-status")).toHaveText(LOG_IS_LATE, { timeout: 8_000 });
  await returnCard(bo, id, await center(zone(bo, "library", ANN)));
  for (const page of [ann, bo]) await expect(page.getByTestId("table-status")).toHaveText(LATE);
  await spineAnswers(ann, 201);
  for (const page of [ann, bo]) await expect(page.getByTestId("table-status")).toHaveCount(0, { timeout: 8_000 });
});

test("a returned card the Spine refuses stops turning, and lies near its library", async ({ browser }) => {
  const [ann, bo] = [await sitDown(browser, ANN), await sitDown(browser, BO)];
  const id = await play(ann, ANN);
  await expect(card(bo, id)).toBeVisible();
  await spineAnswers(ann, 422);
  await returnCard(ann, id, await center(zone(ann, "library", ANN)));
  for (const page of [ann, bo]) {
    await expect(card(page, id)).toHaveCount(1);
    await expect(departing(page)).toHaveCount(0);
  }
  await spineAnswers(ann, 201);
  const start = await center(card(bo, id));
  await dragPointTo(bo, start, { x: start.x - 100, y: start.y });
  await near(ann, id, { x: start.x - 100, y: start.y });
});

test("cards the Spine refuses lie side by side, each with an edge to grab", async ({ browser }) => {
  const [ann, bo] = [await sitDown(browser, ANN), await sitDown(browser, BO)];
  await spineAnswers(ann, 422);
  const ids: string[] = [];
  for (let n = 0; n < 3; n++) {
    const id = await play(ann, ANN);
    await expect(card(ann, id)).toBeVisible();
    await returnCard(ann, id, await center(zone(ann, "library", ANN)));
    await expect(departing(ann)).toHaveCount(0);
    await expect(card(bo, id)).toBeVisible();
    ids.push(id);
  }
  await spineAnswers(ann, 201);
  for (const id of ids) {
    const { x, y, height } = (await card(bo, id).boundingBox())!;
    const edge = { x: x + 3, y: y + height / 2 };
    expect(await bo.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest("[data-card]")?.getAttribute("data-card"), edge)).toBe(id);
  }
});

const WINDOWS = [[1280, 720], [1440, 900], [1920, 1080], [1024, 768], [820, 1180], [667, 375], [390, 844]] as const;

test("with the whole table in view, a notice covers no zone and nobody's name, and its words fit", async ({ browser, page, baseURL }) => {
  test.setTimeout(120_000);
  await joinSeat(page, baseURL, table, "cy-1", "Cy");
  await joinSeat(page, baseURL, table, "dee-1", "Dee");

  async function open([width, height]: readonly [number, number], seatId?: string) {
    const page = await (await browser.newContext({ viewport: { width, height } })).newPage();
    let line: { close(how: { code: number }): Promise<void> };
    let mayDial = true;
    await page.routeWebSocket(/\/connect\?/, (ws) => {
      line = ws;
      if (mayDial) ws.connectToServer();
    });
    await page.goto(`/tt/${table}${seatId ? `?seat=${seatId}` : ""}`);
    await expect(page.locator("[data-zone]")).toHaveCount(21);
    /** The server closes the connection, and nobody answers the next one. */
    const hangUp = async (code: number) => {
      mayDial = false;
      await line.close({ code });
    };
    return { page, hangUp };
  }
  async function isClear(page: Page, says: string) {
    const notice = page.getByTestId("table-status");
    await expect(notice).toContainText(says, { timeout: 8_000 });
    const where = `${says} at ${JSON.stringify(page.viewportSize())}`;
    expect(await notice.evaluate((e) => e.scrollWidth - e.clientWidth), `${where}: the words stay inside`).toBeLessThanOrEqual(0);
    const covered = await notice.evaluate((notice) => {
      const box = notice.getBoundingClientRect();
      return [...document.querySelectorAll<HTMLElement>('[data-zone], [data-testid="seat-title"]')]
        .filter((e) => {
          const { left, right, top, bottom } = e.getBoundingClientRect();
          return left < box.right && box.left < right && top < box.bottom && box.top < bottom;
        })
        .map((e) => `${e.dataset.zone ?? "title"} ${e.dataset.seat ?? e.textContent}`);
    });
    expect(covered, where).toEqual([]);
  }

  for (const size of WINDOWS) {
    const { page } = await open(size);
    await isClear(page, "You're watching");
    await page.context().close();
  }
  const { page: ann } = await open([1280, 720], ANN);
  const id = await play(ann, ANN);
  await expect(card(ann, id)).toBeVisible();
  await spineAnswers(ann, 503);
  await returnCard(ann, id, await center(zone(ann, "library", ANN)));
  for (const size of WINDOWS) {
    const late = await open(size, BO);
    await isClear(late.page, LATE);
    await late.hangUp(1011);
    await isClear(late.page, "Reconnecting");
    await late.page.context().close();

    const outOfDate = await open(size, BO);
    await outOfDate.hangUp(4001);
    const modal = outOfDate.page.getByRole("dialog");
    await expect(modal).toBeVisible();
    const box = (await modal.boundingBox())!;
    expect(Math.abs(box.x + box.width / 2 - size[0] / 2), "in the middle").toBeLessThan(2);
    expect(Math.abs(box.y + box.height / 2 - size[1] / 2), "in the middle").toBeLessThan(2);
    expect(Math.min(box.x, box.y), "all of it on the page").toBeGreaterThan(0);
    await outOfDate.page.context().close();
  }
  await spineAnswers(ann, 201);
});

test("a tab that's out of date asks for a reload, and nothing else can be done until then", async ({ browser }) => {
  const page = await (await browser.newContext()).newPage();
  let tellItToReload = () => {};
  let outOfDate = true;
  await page.routeWebSocket(/\/connect\?/, (ws) => {
    ws.connectToServer();
    if (outOfDate) tellItToReload = () => void ws.close({ code: 4001 });
  });
  await page.goto(`/tt/${table}?seat=${ANN}`);
  const id = await play(page, ANN);
  await expect(card(page, id)).toBeVisible();
  const start = await center(card(page, id));
  await openMenu(page, id);
  tellItToReload();
  const modal = page.getByRole("dialog", { name: "The Tabletop has changed. Reload to keep playing." });
  const reload = modal.getByRole("button", { name: "Reload" });
  await expect(reload).toBeFocused();
  await expect(menu(page)).toHaveCount(0);
  await expect(page.getByTestId("table-status")).toHaveCount(0);

  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  for (let i = 0; i < 3; i++) await page.keyboard.press("Escape");
  await expect(modal).toBeVisible();
  await reload.focus();
  await dragPointTo(page, start, { x: start.x + 200, y: start.y });
  await page.mouse.click(start.x, start.y, { button: "right" });
  await expect(menu(page)).toHaveCount(0);
  await near(page, id, start);
  expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('[data-testid="table"]') ?? null, start), "the table is out of reach").toBeNull();
  await expect(modal).toBeVisible();

  outOfDate = false;
  await Promise.all([page.waitForEvent("load"), reload.click()]);
  await expect(card(page, id)).toBeVisible();
  await expect(modal).toHaveCount(0);
  await dragPointTo(page, start, { x: start.x + 200, y: start.y });
  await near(page, id, { x: start.x + 200, y: start.y });
});

test("a card under a notice can still be picked up", async ({ browser }) => {
  const visitor = await sitDown(browser);
  const notice = visitor.getByTestId("table-status");
  const { x, y } = await center(notice);
  expect(await visitor.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('[data-testid="table"]') !== null, { x, y })).toBe(true);
});

test("with reduced motion, a returned card waits in its library without moving, and is gone once the Spine has heard", async ({ browser }) => {
  const ann = await (await browser.newContext({ reducedMotion: "reduce" })).newPage();
  await ann.goto(`/tt/${table}?seat=${ANN}`);
  const id = await play(ann, ANN);
  await expect(card(ann, id)).toBeVisible();
  await spineAnswers(ann, 503);
  const kept = await keepAnimations(ann);
  const moving = () => ann.evaluate(() => document.getAnimations().length);
  const library = await center(zone(ann, "library", ANN));
  const start = await center(card(ann, id));
  await ann.mouse.move(start.x, start.y);
  await ann.mouse.down();
  await ann.mouse.move(library.x, library.y, { steps: 3 });
  await expect(ann.getByTestId("portal")).toBeVisible();
  expect(await moving(), "the portal under a held card").toBe(0);
  await ann.mouse.up();
  await expect(departing(ann)).toHaveCount(1);
  await expect(ann.getByTestId("departing-portal")).toHaveCount(1);
  expect(await moving()).toBe(0);
  await spineAnswers(ann, 201);
  await expect(departing(ann)).toHaveCount(0, { timeout: 8_000 });
  await expect(ann.getByTestId("departing-portal")).toHaveCount(0);
  expect(await ann.evaluate(() => (window as any).kept.length), "nothing was played from a script").toBe(0);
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

test("a tapped card dropped in a graveyard or exile turns upright for everyone as it lands, with one swing, and the Spine hears only the move", async ({ browser }) => {
  const [ann, bo] = [await sitDown(browser, ANN), await sitDown(browser, BO)];
  const heard: string[] = [];
  for (const kind of ["graveyard", "exile"]) {
    const id = await play(ann, ANN);
    await expect(card(bo, id)).toBeVisible();
    const at = await center(card(ann, id));
    await ann.mouse.click(at.x, at.y);
    for (const page of [ann, bo]) await expectTapped(page, id, true);
    await ann.waitForTimeout(600);
    const swings = [await countSwings(ann), await countSwings(bo)];
    const spot = await center(zone(ann, kind, ANN));
    await dragPointTo(ann, at, spot);
    for (const page of [ann, bo]) {
      await expectTapped(page, id, false);
      await near(page, id, spot);
    }
    await expect.poll(() => heardBySpine(ann)).toEqual([...heard, "Ann card.tapped", "Ann card.moved"]);
    await ann.waitForTimeout(600);
    for (const count of swings) expect(await count(id)).toEqual([500]);
    await dragPointTo(ann, spot, { x: spot.x + 10, y: spot.y });
    for (const page of [ann, bo]) await near(page, id, { x: spot.x + 10, y: spot.y });
    for (const count of swings) expect(await count(id)).toEqual([500]);
    heard.push("Ann card.tapped", "Ann card.moved", "Ann card.moved");
  }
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

/** Opens a card's menu where the player sees the card. */
async function openMenu(page: Page, id: string) {
  const { x, y } = await center(card(page, id));
  await page.mouse.click(x, y, { button: "right" });
  await expect(menu(page)).toBeVisible();
}
const menu = (page: Page) => page.getByRole("menu");
const item = (page: Page, name: string) => page.getByRole("menuitem", { name, exact: true });
const choose = async (page: Page, id: string, name: string) => {
  await openMenu(page, id);
  await item(page, name).click();
  await expect(menu(page)).toHaveCount(0);
};
const shows = (page: Page, id: string, src: string) => expect(card(page, id).locator("img")).toHaveAttribute("src", src);
const isFaceDown = (page: Page, id: string, faceDown = true) => expect(card(page, id).getByTestId("card-back")).toHaveCount(faceDown ? 1 : 0);
/** A spot on the table with nothing on it. */
const BARE = { x: 20, y: 700 };

test("from a card's menu, a player transforms it and turns it over; everyone sees, and the Spine hears who did it", async ({ browser }) => {
  const [ann, bo] = [await sitDown(browser, ANN), await sitDown(browser, BO)];
  const id = await play(ann, ANN, { backImageUrl: BACK });
  const start = await center(card(ann, id));
  await expect(card(bo, id)).toBeVisible();
  await choose(bo, id, "Transform");
  for (const page of [ann, bo]) await shows(page, id, BACK);

  await openMenu(ann, id);
  await expect(menu(ann).getByRole("menuitem")).toHaveText(["Transform", "Turn face down", "Tap"]);
  await item(ann, "Turn face down").click();
  for (const page of [ann, bo]) {
    await isFaceDown(page, id);
    await expect(card(page, id).locator("img")).toHaveCount(0);
  }
  await openMenu(bo, id);
  await expect(menu(bo).getByRole("menuitem")).toHaveText(["Turn face up", "Tap"]);
  await item(bo, "Turn face up").click();
  for (const page of [ann, bo]) await shows(page, id, BACK);
  await choose(ann, id, "Transform");
  for (const page of [ann, bo]) await shows(page, id, FRONT);
  await choose(ann, id, "Tap");
  for (const page of [ann, bo]) await expectTapped(page, id, true);
  await choose(ann, id, "Untap");
  for (const page of [ann, bo]) {
    await expectTapped(page, id, false);
    await near(page, id, start);
  }
  await expect.poll(() => heardBySpine(ann)).toEqual(["Bo card.transformed", "Ann card.turned-face-down", "Bo card.turned-face-up", "Ann card.transformed", "Ann card.tapped", "Ann card.untapped"]);
});

test("a card's menu says what that card can do: no Transform without a printed back, and a card tapped in a graveyard untaps", async ({ browser }) => {
  const ann = await sitDown(browser, ANN);
  const id = await play(ann, ANN);
  const at = await center(card(ann, id));
  await ann.mouse.click(at.x, at.y);
  await expectTapped(ann, id, true);
  await dragPointTo(ann, at, await center(zone(ann, "graveyard", ANN)));
  await expectTapped(ann, id, false);
  await choose(ann, id, "Tap");
  await expectTapped(ann, id, true);
  await openMenu(ann, id);
  await expect(menu(ann).getByRole("menuitem")).toHaveText(["Turn face down", "Untap"]);
  await item(ann, "Untap").click();
  await expectTapped(ann, id, false);
});

test("a card's menu closes without doing anything: a press elsewhere, Escape, a pan, or its card moving or leaving", async ({ browser }) => {
  const [ann, bo] = [await sitDown(browser, ANN), await sitDown(browser, BO)];
  const other = await play(ann, ANN);
  const start = await center(card(ann, other));
  await dragPointTo(ann, start, { x: start.x + 200, y: start.y });
  const id = await play(ann, ANN);
  await expect(card(ann, id)).toBeVisible();

  await openMenu(ann, id);
  await ann.mouse.click(start.x + 200, start.y);
  await expect(menu(ann)).toHaveCount(0);
  expect(await isTapped(ann, other), "the press only closes the menu").toBe(false);
  await openMenu(ann, id);
  await ann.keyboard.press("Escape");
  await expect(menu(ann)).toHaveCount(0);
  await openMenu(ann, id);
  await ann.mouse.move(BARE.x, BARE.y);
  await ann.mouse.wheel(0, 30);
  await expect(menu(ann)).toHaveCount(0);
  await ann.mouse.wheel(0, -30);

  await openMenu(ann, id);
  const inTheMenu = await center(menu(ann));
  await ann.mouse.move(inTheMenu.x, inTheMenu.y);
  await ann.mouse.wheel(0, 30);
  await expect(menu(ann), "a wheel over the menu itself").toHaveCount(0);

  // What lies over the table, like the status notice, hears its own presses.
  await ann.evaluate(() => document.body.append(Object.assign(document.createElement("div"), { id: "notice", style: "position: fixed; left: 0; top: 0; width: 50px; height: 50px; z-index: 9" })));
  await openMenu(ann, id);
  await ann.mouse.click(25, 25);
  await expect(menu(ann), "a press on what isn't the table").toHaveCount(0);

  await openMenu(ann, id);
  const at = await center(card(bo, id));
  await bo.mouse.click(at.x, at.y);
  await expect(item(ann, "Untap"), "it keeps up with the card").toBeVisible();
  await dragPointTo(bo, at, { x: at.x - 60, y: at.y });
  await expect(menu(ann)).toHaveCount(0);

  await openMenu(ann, id);
  const returned = { ...cardPlayed(table), name: "card.returned", payload: { card: { cardDefinitionId: randomUUID(), instanceId: id }, gameCardIndex: 3, seat: ANN } };
  await ann.request.post(`/test/tables/${table}/cards/remove`, { data: returned });
  await expect(menu(ann)).toHaveCount(0);
});

test("a card's menu from the keyboard: arrows, Enter, and the focus goes back", async ({ browser }) => {
  const ann = await sitDown(browser, ANN);
  const id = await play(ann, ANN, { backImageUrl: BACK });
  await expect(card(ann, id)).toBeVisible();
  await ann.evaluate(() => {
    const button = Object.assign(document.createElement("button"), { id: "before" });
    document.body.append(button);
    button.focus();
  });
  // A real press would take the focus off the button before the menu opens.
  await card(ann, id).dispatchEvent("contextmenu", { clientX: 640, clientY: 360, button: 2 });
  await expect(item(ann, "Transform")).toBeFocused();
  await ann.keyboard.press("ArrowDown");
  await expect(item(ann, "Turn face down")).toBeFocused();
  await expect(item(ann, "Turn face down")).toHaveCSS("outline-width", "3px");
  await ann.keyboard.press("ArrowUp");
  await ann.keyboard.press("ArrowUp");
  await expect(item(ann, "Tap")).toBeFocused();
  await ann.keyboard.press("ArrowDown");
  await ann.keyboard.press("Enter");
  await shows(ann, id, BACK);
  await expect(menu(ann)).toHaveCount(0);
  await expect(ann.locator("#before")).toBeFocused();
});

test("another player's transform while a menu item is pressed isn't undone", async ({ browser }) => {
  const [ann, bo] = [await sitDown(browser, ANN), await sitDown(browser, BO)];
  const id = await play(ann, ANN, { backImageUrl: BACK });
  await expect(card(bo, id)).toBeVisible();
  await openMenu(ann, id);
  const transform = await center(item(ann, "Transform"));
  await ann.mouse.move(transform.x, transform.y);
  await ann.mouse.down();
  await choose(bo, id, "Transform");
  await shows(ann, id, BACK);
  await ann.mouse.up();
  await expect(menu(ann)).toHaveCount(0);
  await ann.waitForTimeout(300);
  for (const page of [ann, bo]) await shows(page, id, BACK);
  expect(await heardBySpine(ann)).toEqual(["Bo card.transformed"]);
});

test("a card turned face down under an open menu takes Transform away, and the keys still work", async ({ browser }) => {
  const [ann, bo] = [await sitDown(browser, ANN), await sitDown(browser, BO)];
  const id = await play(ann, ANN, { backImageUrl: BACK });
  await expect(card(bo, id)).toBeVisible();
  await openMenu(ann, id);
  await expect(item(ann, "Transform")).toBeFocused();
  await choose(bo, id, "Turn face down");
  await expect(menu(ann).getByRole("menuitem")).toHaveText(["Turn face up", "Tap"]);
  await expect(item(ann, "Turn face up")).toBeFocused();
  await ann.keyboard.press("Enter");
  for (const page of [ann, bo]) await shows(page, id, FRONT);
});

test("a right-click never drags, taps, or interrupts a drag", async ({ browser }) => {
  const [ann, bo] = [await sitDown(browser, ANN), await sitDown(browser, BO)];
  const id = await play(ann, ANN, { backImageUrl: BACK });
  const start = await center(card(ann, id));
  await ann.mouse.move(start.x, start.y);
  await ann.mouse.down({ button: "right" });
  await ann.mouse.move(start.x + 80, start.y, { steps: 3 });
  await ann.mouse.up({ button: "right" });
  await near(ann, id, start);
  expect(await isTapped(ann, id)).toBe(false);
  await ann.keyboard.press("Escape");

  // The main button with ctrl, on a Mac: a press, and then the browser asks for a menu.
  await ann.mouse.move(start.x, start.y);
  await ann.mouse.down();
  await card(ann, id).dispatchEvent("contextmenu", { clientX: start.x, clientY: start.y, button: 0, ctrlKey: true });
  await expect(menu(ann)).toBeVisible();
  await ann.mouse.up();
  await expect(menu(ann)).toBeVisible();
  expect(await isTapped(ann, id)).toBe(false);
  await ann.keyboard.press("Escape");

  const held = { x: start.x + 200, y: start.y };
  await ann.mouse.move(start.x, start.y);
  await ann.mouse.down();
  await ann.mouse.move(held.x, held.y, { steps: 3 });
  await ann.mouse.click(held.x, held.y, { button: "right" });
  await expect(menu(ann)).toHaveCount(0);
  await near(bo, id, held);
  await ann.mouse.up();
  for (const page of [ann, bo]) await near(page, id, held);
});

test("a finger held still on a card opens its menu, and lifting it chooses nothing", async ({ browser }) => {
  const context = await browser.newContext({ hasTouch: true });
  const ann = await context.newPage();
  await ann.goto(`/tt/${table}?seat=${ANN}`);
  await expect(ann.locator('[data-zone="stack"]')).toBeVisible();
  const id = await play(ann, ANN, { backImageUrl: BACK });
  const at = await center(card(ann, id));
  const finger = await context.newCDPSession(ann);
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", ...touchPoints: Array<{ x: number; y: number }>) => finger.send("Input.dispatchTouchEvent", { type, touchPoints });

  await touch("touchStart", at);
  await expect(menu(ann)).toBeVisible();
  await touch("touchEnd");
  await ann.waitForTimeout(300);
  await expect(menu(ann)).toBeVisible();
  await shows(ann, id, FRONT);
  await item(ann, "Transform").tap();
  await shows(ann, id, BACK);

  await touch("touchStart", at);
  await touch("touchMove", { x: at.x + 60, y: at.y });
  await ann.waitForTimeout(700);
  await expect(menu(ann), "a drag isn't a long press").toHaveCount(0);
  await touch("touchEnd");
  await near(ann, id, { x: at.x + 60, y: at.y });

  await touch("touchStart", { x: at.x + 60, y: at.y });
  await touch("touchStart", { x: at.x + 60, y: at.y }, { x: at.x + 300, y: at.y });
  await ann.waitForTimeout(700);
  await expect(menu(ann), "nor are two fingers").toHaveCount(0);
  await touch("touchEnd");
  expect(await heardBySpine(ann)).toEqual(expect.arrayContaining(["Ann card.transformed", "Ann card.moved"]));
});

test("a card's menu stays on the page", async ({ browser }) => {
  const ann = await sitDown(browser, ANN);
  const id = await play(ann, ANN, { backImageUrl: BACK });
  const page = ann.viewportSize()!;
  const corner = { x: page.width - 15, y: page.height - 15 };
  await dragPointTo(ann, await center(card(ann, id)), corner);
  await near(ann, id, corner);
  await ann.mouse.click(corner.x, corner.y, { button: "right" });
  const box = (await menu(ann).boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(corner.x + 1);
  expect(box.y + box.height).toBeLessThanOrEqual(corner.y + 1);
});

test("when another player's tap turns a card away from under its menu, a dotted line shows which card it is", async ({ browser }) => {
  const [ann, bo] = [await sitDown(browser, ANN), await sitDown(browser, BO)];
  const id = await play(ann, ANN, { backImageUrl: BACK });
  const low = { x: 640, y: 680 };
  await dragPointTo(ann, await center(card(ann, id)), low);
  await near(bo, id, low);
  const { y: top } = (await card(ann, id).boundingBox())!;
  await ann.mouse.click(low.x, top + 2, { button: "right" });
  await expect(menu(ann)).toBeVisible();
  const line = ann.getByTestId("menu-line");
  await expect(line, "the menu lies over the card").toHaveCount(0);

  await bo.mouse.click(low.x, low.y);
  await expect(line).toHaveCount(1);
  const end = await line.locator("line").first().evaluate((line: SVGLineElement) => ({ x: line.x1.baseVal.value, y: line.y1.baseVal.value }));
  expect(end.x).toBeCloseTo(low.x, 0);
  expect(end.y).toBeCloseTo(low.y, 0);
  await item(ann, "Untap").click();
  await expect(line).toHaveCount(0);
});

test("a visitor has no menu", async ({ browser }) => {
  const [ann, visitor] = [await sitDown(browser, ANN), await sitDown(browser)];
  const id = await play(ann, ANN);
  await expect(card(visitor, id)).toBeVisible();
  const at = await center(card(visitor, id));
  await visitor.mouse.click(at.x, at.y, { button: "right" });
  await visitor.waitForTimeout(300);
  await expect(menu(visitor)).toHaveCount(0);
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

test("a player who leaves mid-drag puts the card back, and nobody takes it out of their hand", async ({ browser }) => {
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
  await bo.mouse.up();
  for (const page of [ann, bo]) await near(page, id, { x: start.x + 200, y: start.y });

  await ann.close();
  await near(bo, id, start);
  await dragPointTo(bo, start, { x: start.x + 50, y: start.y });
  await near(bo, id, { x: start.x + 50, y: start.y });
  expect((await heardBySpine(bo)).filter((e: string) => e !== "Bo card.moved")).toEqual([]);
});

/** The shadow under a card, in table units: across, down, blur. */
const shadowOf = (page: Page, id: string) => card(page, id).evaluate((e) => getComputedStyle(e).boxShadow);

test("a held card is its holder's: a shadow for everyone, and a click or right-click of another does nothing", async ({ browser }) => {
  const [ann, bo, visitor] = [await sitDown(browser, ANN), await sitDown(browser, BO), await sitDown(browser)];
  const id = await play(ann, BO, { backImageUrl: BACK });
  const start = await center(card(ann, id));
  await expect(card(bo, id)).toBeVisible();
  expect(await shadowOf(ann, id)).toBe("none");
  await openMenu(bo, id);

  await ann.mouse.move(start.x, start.y);
  await ann.mouse.down();
  await ann.mouse.move(start.x + 200, start.y, { steps: 3 });
  const held = { x: start.x + 200, y: start.y };
  await expect(menu(bo), "an open menu closes").toHaveCount(0);
  for (const page of [ann, bo, visitor]) {
    await near(page, id, held);
    await expect.poll(() => shadowOf(page, id)).toBe("rgba(0, 0, 0, 0.8) 0px 26px 40px 0px");
  }
  await expect(card(bo, id)).not.toHaveCSS("cursor", "grab");

  const swings = await countSwings(bo);
  await bo.mouse.click(held.x + 3, held.y);
  expect(await bo.evaluate(({ x, y }) => {
    const press = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 2 });
    document.elementFromPoint(x, y)!.dispatchEvent(press);
    return press.defaultPrevented;
  }, held), "nor the browser's own menu").toBe(true);
  await bo.waitForTimeout(300);
  await expect(menu(bo)).toHaveCount(0);
  expect(await swings(id)).toEqual([]);
  expect(await isTapped(bo, id)).toBe(false);

  await ann.mouse.up();
  for (const page of [ann, bo, visitor]) await expect.poll(() => shadowOf(page, id)).toBe("none");
  await bo.mouse.click(held.x, held.y);
  await expectTapped(ann, id, true);
  expect(await heardBySpine(ann)).toEqual(["Ann card.moved", "Bo card.tapped"]);

  // Tapped, its shadow still falls down the screen.
  await ann.mouse.move(held.x, held.y);
  await ann.mouse.down();
  await ann.mouse.move(start.x, start.y, { steps: 3 });
  await expect.poll(() => shadowOf(bo, id)).toBe("rgba(0, 0, 0, 0.8) 26px 0px 40px 0px");
  await ann.mouse.up();
});

test("when two players grab one card at once, one has it, and the other's hand is empty", async ({ browser }) => {
  const [ann, bo] = [await sitDown(browser, ANN), await sitDown(browser, BO)];
  const id = await play(ann, ANN);
  await expect(card(bo, id)).toBeVisible();
  const start = await center(card(ann, id));
  for (const page of [ann, bo]) {
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
  }
  const [anns, bos] = [{ x: start.x + 200, y: start.y }, { x: start.x - 200, y: start.y }];
  await Promise.all([ann.mouse.move(anns.x, anns.y, { steps: 3 }), bo.mouse.move(bos.x, bos.y, { steps: 3 })]);
  const holders = async () => Promise.all([ann, bo].map((page) => page.getByTestId("table").evaluate((e) => getComputedStyle(e).cursor === "grabbing")));
  await expect.poll(async () => (await holders()).filter(Boolean).length).toBe(1);
  const annHasIt = (await holders())[0];
  const held = annHasIt ? anns : bos;
  for (const page of [ann, bo]) await near(page, id, held);

  const [winner, loser] = annHasIt ? [ann, bo] : [bo, ann];
  await loser.mouse.up();
  await winner.keyboard.press("Escape");
  await winner.mouse.up();
  for (const page of [ann, bo]) await near(page, id, start);

  // A press that isn't a drag yet loses the card too.
  await loser.mouse.move(start.x, start.y);
  await loser.mouse.down();
  await winner.mouse.move(start.x, start.y);
  await winner.mouse.down();
  await winner.mouse.move(held.x, held.y, { steps: 3 });
  await near(loser, id, held);
  await loser.mouse.up();
  await winner.keyboard.press("Escape");
  await winner.mouse.up();
  for (const page of [ann, bo]) await near(page, id, start);
  await expectTapped(loser, id, false);
  expect(await heardBySpine(ann)).toEqual([]);
});

test("a dragger whose connection drops loses the card from their hand, for good, and can pick it up again once they're back", async ({ browser }) => {
  const bo = await sitDown(browser, BO);
  const ann = await (await browser.newContext()).newPage();
  let cut = () => {};
  let isCut = false;
  await ann.routeWebSocket(/\/connect/, (socket) => {
    if (isCut) return void socket.close();
    const server = socket.connectToServer();
    cut = () => void (server.close(), socket.close());
  });
  await ann.goto(`/tt/${table}?seat=${ANN}`);
  const id = await play(bo, ANN);
  await expect(card(ann, id)).toBeVisible();
  const start = await center(card(ann, id));
  await ann.mouse.move(start.x, start.y);
  await ann.mouse.down();
  const held = { x: start.x + 200, y: start.y };
  await ann.mouse.move(held.x, held.y, { steps: 3 });
  await near(bo, id, held);

  isCut = true;
  cut();
  await near(bo, id, start);
  await expect(ann.getByTestId("table-status")).toContainText("Reconnecting");
  await near(ann, id, start);
  isCut = false;
  await expect(ann.getByTestId("table-status")).toHaveCount(0, { timeout: 8_000 });
  await ann.mouse.move(held.x, held.y + 50, { steps: 3 });
  await ann.mouse.up();
  await ann.waitForTimeout(300);
  for (const page of [ann, bo]) await near(page, id, start);
  expect(await heardBySpine(ann)).toEqual([]);

  await dragPointTo(ann, start, held);
  for (const page of [ann, bo]) await near(page, id, held);
  await expect.poll(() => heardBySpine(ann)).toEqual(["Ann card.moved"]);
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

test("a seat's title reads in two of its deck's colors, on a box as wide as its words", async ({ page, browser, baseURL }) => {
  await joinSeat(page, baseURL, table, "cy-1", "Cy", { primaryColor: "#101040", secondaryColor: "#f0c010" });
  await joinSeat(page, baseURL, table, "dee-1", "Dee", { deckName: "A deck whose name goes on and on ".repeat(5), primaryColor: "#101040", secondaryColor: "#f0c010" });
  const ann = await sitDown(browser, ANN);
  const title = (name: string) => ann.getByTestId("seat-title").filter({ hasText: name });
  await expect(title("Cy")).toHaveCSS("color", "rgb(16, 16, 64)");
  await expect(title("Cy")).toHaveCSS("background-color", "rgb(240, 192, 16)");
  await expect(title("Ann"), "with no colors from the Shuffler").toHaveCSS("background-color", "rgb(221, 199, 221)");
  const width = async (name: string) => (await title(name).boundingBox())!.width;
  const mat = (await zone(ann, "playmat", "cy-1").boundingBox())!.width;
  expect(await width("Cy")).toBeLessThan(mat / 2);
  expect(await width("Dee")).toBeLessThan(mat);
});

test("a mat whose picture doesn't load has the default one, or a plain color that a dark sleeve stands out from", async ({ page, browser, baseURL }) => {
  const gone = { playmatImageUrl: "http://pictures.test/gone.png" };
  await joinSeat(page, baseURL, table, "cy-1", "Cy", { ...gone, sleeveColor: "#dfc976", primaryColor: "#dfc976", secondaryColor: "#702030" });
  await joinSeat(page, baseURL, table, "dee-1", "Dee", { ...gone, sleeveColor: "#304070", primaryColor: "#304070", secondaryColor: "#b0d070" });
  const ann = await sitDown(browser, ANN, (page) => page.route("http://pictures.test/**", (route) => route.abort()));
  const mat = (seat: string) => zone(ann, "playmat", seat).getByTestId("mat-with-no-picture");
  for (const seat of ["cy-1", BO]) await expect(mat(seat)).toHaveCSS("background-image", /default-playmat/);
  await expect(mat("dee-1")).toHaveCSS("background-image", "none");
  await expect(mat("dee-1")).toHaveCSS("background-color", "rgb(176, 208, 112)");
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
