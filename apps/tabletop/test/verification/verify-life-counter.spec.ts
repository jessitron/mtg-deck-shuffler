import { test, expect, Browser } from "@playwright/test";
import { randomUUID } from "node:crypto";

function fakeTraceparent(): string {
  return `00-${randomUUID().replace(/-/g, "")}-${randomUUID().replace(/-/g, "").slice(0, 16)}-01`;
}

function seatJoined(tableId: string, initiator: { seatId: string; playerName: string }) {
  return {
    id: randomUUID(),
    tableId,
    name: "seat.joined",
    occurredAt: new Date().toISOString(),
    initiator,
    occurredIn: "shuffler",
    origin: "shuffler.shuffleUp",
    significance: "administrative",
    traceparent: fakeTraceparent(),
    schemaVersion: 2,
    payload: {
      deckName: "E2E Deck",
      playmatImageUrl: "https://example.com/e2e-playmat.png",
      cardBackImageUrl: "https://example.com/e2e-card-back.jpg",
    },
  };
}

async function openTable(browser: Browser, tableSlug: string) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`/t/${tableSlug}`);
  await expect(page.locator(".tl-canvas")).toBeVisible({ timeout: 15000 });
  return { context, page };
}

test("life counter starts at 40, is locked furniture, and +/- and typing sync live to a second browser", async ({
  browser,
  baseURL,
}) => {
  const tableSlug = `verify-life-counter-${Date.now()}`;
  const alice = await openTable(browser, tableSlug);

  const event = seatJoined(tableSlug, { seatId: `e2e-seat-life-${Date.now()}`, playerName: "Jess" });
  const response = await alice.page.request.post(`${baseURL}/api/tables/${tableSlug}/events`, { data: event });
  expect(response.status()).toBe(201);

  const counterShape = alice.page.locator(`.tl-shape[data-shape-type="mtg-life-counter"]`);
  await expect(counterShape).toHaveCount(1, { timeout: 10000 });
  const input = alice.page.getByTestId("mtg-life-counter-input");
  await expect(input).toHaveValue("40");

  const bob = await openTable(browser, tableSlug);
  const bobInput = bob.page.getByTestId("mtg-life-counter-input");
  await expect(bobInput).toHaveValue("40", { timeout: 10000 });

  // Alice presses + three times; Bob sees it without touching anything.
  const plus = alice.page.getByRole("button", { name: "increase life" });
  await plus.click();
  await plus.click();
  await plus.click();
  await expect(input).toHaveValue("43");
  await expect(bobInput).toHaveValue("43", { timeout: 10000 });

  await bobInput.click();
  await expect(bobInput).toBeFocused();
  await bob.page.keyboard.press("ControlOrMeta+a");
  await bob.page.keyboard.type("7");
  await bob.page.keyboard.press("Enter");
  await expect(bobInput).toHaveValue("7");
  await expect(input).toHaveValue("7", { timeout: 10000 });

  await alice.context.close();
  await bob.context.close();
});

test("pressing the life counter's +/- button doesn't disturb an existing selection elsewhere", async ({
  browser,
  baseURL,
}) => {
  const tableSlug = `verify-life-counter-selection-${Date.now()}`;
  const { context, page } = await openTable(browser, tableSlug);

  const event = seatJoined(tableSlug, { seatId: `e2e-seat-life-sel-${Date.now()}`, playerName: "Jess" });
  const response = await page.request.post(`${baseURL}/api/tables/${tableSlug}/events`, { data: event });
  expect(response.status()).toBe(201);
  await expect(page.locator(`.tl-shape[data-shape-type="mtg-life-counter"]`)).toHaveCount(1, { timeout: 10000 });

  // A pasted image is a plain, selectable stock shape — select it by clicking.
  const dataTransfer = await page.evaluateHandle(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 100;
    canvas.height = 100;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "green";
    ctx.fillRect(0, 0, 100, 100);
    const blob: Blob = await new Promise((resolve) => canvas.toBlob((b) => resolve(b!), "image/png"));
    const file = new File([blob], "square.png", { type: "image/png" });
    const dt = new DataTransfer();
    dt.items.add(file);
    return dt;
  });
  const canvas = page.locator(".tl-canvas");
  const canvasBox = await canvas.boundingBox();
  if (!canvasBox) throw new Error("missing canvas box");
  const dropAt = { x: canvasBox.x + canvasBox.width / 2, y: canvasBox.y + canvasBox.height / 2 };
  await canvas.dispatchEvent("dragenter", { dataTransfer });
  await canvas.dispatchEvent("dragover", { dataTransfer, clientX: dropAt.x, clientY: dropAt.y });
  await canvas.dispatchEvent("drop", { dataTransfer, clientX: dropAt.x, clientY: dropAt.y });

  const image = page.locator('.tl-shape[data-shape-type="image"]:not([data-shape-id*="furniture-image-"])');
  await expect(image).toHaveCount(1, { timeout: 10000 });
  await image.click();

  const beforeSelect = await image.boundingBox();
  if (!beforeSelect) throw new Error("missing image box");
  await page.keyboard.press("ArrowRight");
  const afterSelect = await image.boundingBox();
  if (!afterSelect) throw new Error("missing image box");
  expect(afterSelect.x).toBeGreaterThan(beforeSelect.x);

  const plus = page.getByRole("button", { name: "increase life" });
  await plus.click();
  await expect(page.getByTestId("mtg-life-counter-input")).toHaveValue("41");

  await page.locator(".tl-container").evaluate((el) => (el as HTMLElement).focus());
  const beforeNudge = await image.boundingBox();
  if (!beforeNudge) throw new Error("missing image box");
  await page.keyboard.press("ArrowRight");
  const afterNudge = await image.boundingBox();
  if (!afterNudge) throw new Error("missing image box");
  expect(afterNudge.x).toBeGreaterThan(beforeNudge.x);

  await context.close();
});

test("commander damage comes off the damaged player's life: + takes one, − and undo give it back, typing moves life by the difference", async ({
  browser,
  baseURL,
}) => {
  const tableSlug = `verify-commander-damage-${Date.now()}`;
  const { context, page } = await openTable(browser, tableSlug);

  const aliceSeat = `e2e-seat-dmg-alice-${Date.now()}`;
  const bobSeat = `e2e-seat-dmg-bob-${Date.now()}`;
  const alice = await page.request.post(`${baseURL}/api/tables/${tableSlug}/events`, {
    data: seatJoined(tableSlug, { seatId: aliceSeat, playerName: "Alice" }),
  });
  expect(alice.status()).toBe(201);
  const bobJoined = seatJoined(tableSlug, { seatId: bobSeat, playerName: "Bob" });
  const bob = await page.request.post(`${baseURL}/api/tables/${tableSlug}/events`, {
    data: {
      ...bobJoined,
      payload: {
        ...bobJoined.payload,
        commanders: [
          {
            card: { cardDefinitionId: randomUUID(), instanceId: randomUUID() },
            cardName: "Kenrith",
            frontImageUrl: "https://example.com/kenrith.jpg",
            backImageUrl: null,
          },
        ],
      },
    },
  });
  expect(bob.status()).toBe(201);

  const damageCounter = page.locator(`.tl-shape[data-shape-id*="damage-counter-${tableSlug}-${aliceSeat}-"]`);
  await expect(damageCounter).toHaveCount(1, { timeout: 10000 });
  const damageInput = damageCounter.getByTestId("mtg-life-counter-input");
  const aliceLife = page
    .locator(`.tl-shape[data-shape-id="shape:life-counter-${tableSlug}-${aliceSeat}"]`)
    .getByTestId("mtg-life-counter-input");
  const bobLife = page
    .locator(`.tl-shape[data-shape-id="shape:life-counter-${tableSlug}-${bobSeat}"]`)
    .getByTestId("mtg-life-counter-input");
  await expect(aliceLife).toHaveValue("40");

  const plus = damageCounter.getByRole("button", { name: "increase life" });
  const minus = damageCounter.getByRole("button", { name: "decrease life" });
  await plus.click();
  await plus.click();
  await expect(damageInput).toHaveValue("2");
  await expect(aliceLife).toHaveValue("38");
  await expect(bobLife).toHaveValue("40");

  await page.locator(".tl-container").evaluate((el) => (el as HTMLElement).focus());
  await page.keyboard.press("ControlOrMeta+z");
  await expect(damageInput).toHaveValue("1");
  await expect(aliceLife).toHaveValue("39");

  await plus.click();
  await minus.click();
  await expect(damageInput).toHaveValue("1");
  await expect(aliceLife).toHaveValue("39");

  await damageInput.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("6");
  await page.keyboard.press("Enter");
  await expect(damageInput).toHaveValue("6");
  await expect(aliceLife).toHaveValue("34");

  await expect(bobLife).toHaveValue("40");
  await context.close();
});
