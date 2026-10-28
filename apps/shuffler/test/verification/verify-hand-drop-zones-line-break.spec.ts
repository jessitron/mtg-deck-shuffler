import { test, expect, Page } from '@playwright/test';
import { seedGame } from './seedGame.js';

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:3001';

test.setTimeout(90000);
// Tall enough that both rows of the hand are on screen, where hit-testing works.
test.use({ viewport: { width: 1280, height: 1600 } });

type Box = { x: number; y: number; width: number; height: number };

async function handCardBoxes(page: Page): Promise<Box[]> {
  return page.locator('#hand-cards .card-container').evaluateAll((cards) =>
    cards.map((c) => {
      const r = c.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    })
  );
}

async function handCardIds(page: Page): Promise<string[]> {
  return page.locator('#hand-cards .card-container').evaluateAll((cards) => cards.map((c) => c.id));
}

async function dropPositionAt(page: Page, x: number, y: number): Promise<string | null> {
  return page.evaluate(([px, py]) => {
    const el = document.elementFromPoint(px, py);
    return el?.closest('.hand-drop-zone')?.getAttribute('data-hand-position') ?? null;
  }, [x, y]);
}

async function dragCard(page: Page, from: Box, toX: number, toY: number) {
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(toX, toY, { steps: 10 });
  await page.mouse.up();
}

/** The index of the first card on the hand's second row. */
function firstIndexOfSecondRow(boxes: Box[]): number {
  const index = boxes.findIndex((b) => b.y > boxes[0].y);
  expect(index).toBeGreaterThan(0); // the hand must wrap for this to mean anything
  return index;
}

test.describe('Hand drop zones across a line break', () => {
  test('the gap at a line break can be dropped on from either side', async ({ page }) => {
    const gameId = await seedGame(page);
    await page.goto(`${BASE_URL}/game/${gameId}`);

    const boxes = await handCardBoxes(page);
    const k = firstIndexOfSecondRow(boxes);
    const endOfRowOne = boxes[k - 1];
    const startOfRowTwo = boxes[k];

    const atEndOfRowOne = { x: endOfRowOne.x + endOfRowOne.width - 10, y: endOfRowOne.y + endOfRowOne.height / 2 };
    const atStartOfRowTwo = { x: startOfRowTwo.x + 10, y: startOfRowTwo.y + startOfRowTwo.height / 2 };

    expect(await dropPositionAt(page, atEndOfRowOne.x, atEndOfRowOne.y)).toBe(String(k));
    expect(await dropPositionAt(page, atStartOfRowTwo.x, atStartOfRowTwo.y)).toBe(String(k));

    // Drop the first card at the end of row one: it lands between the cards that were k-1 and k.
    const idsBefore = await handCardIds(page);
    await dragCard(page, boxes[0], atEndOfRowOne.x, atEndOfRowOne.y);
    const expectedAfterFirstDrop = [...idsBefore.slice(1, k), idsBefore[0], ...idsBefore.slice(k)];
    await expect.poll(() => handCardIds(page)).toEqual(expectedAfterFirstDrop);

    // Drop the (new) first card at the start of row two: same gap, same result.
    await page.waitForFunction(() => document.getAnimations().length === 0);
    const boxesAfter = await handCardBoxes(page);
    const k2 = firstIndexOfSecondRow(boxesAfter);
    const rowTwoStart = boxesAfter[k2];
    await dragCard(page, boxesAfter[0], rowTwoStart.x + 10, rowTwoStart.y + rowTwoStart.height / 2);
    const expectedAfterSecondDrop = [...expectedAfterFirstDrop.slice(1, k2), expectedAfterFirstDrop[0], ...expectedAfterFirstDrop.slice(k2)];
    await expect.poll(() => handCardIds(page)).toEqual(expectedAfterSecondDrop);

    console.log(`SUCCESS: the gap before hand position ${k} accepts drops from the end of row one and the start of row two`);
  });
});
