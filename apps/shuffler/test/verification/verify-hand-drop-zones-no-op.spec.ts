import { test, expect, Page } from '@playwright/test';
import { seedGame } from './seedGame.js';

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:3001';

test.setTimeout(90000);
// Tall enough that the hand is on screen, where hit-testing works.
test.use({ viewport: { width: 1280, height: 1600 } });

async function armedPositions(page: Page): Promise<string[]> {
  return page.locator('#hand-cards .hand-drop-zone.drag-over').evaluateAll((zones) =>
    zones.map((z) => z.getAttribute('data-hand-position') ?? '')
  );
}

/** Playwright's simulated drag fires dragover only on mouse moves, so nudge once on arrival. */
async function dragTo(page: Page, x: number, y: number) {
  await page.mouse.move(x, y, { steps: 10 });
  await page.mouse.move(x + 1, y);
}

test.describe('Hand drop zones that would not move the card', () => {
  test('the gaps beside the dragged card do not light up; the next gap over does', async ({ page }) => {
    const gameId = await seedGame(page);
    await page.goto(`${BASE_URL}/game/${gameId}`);

    const boxes = await page.locator('#hand-cards .card-container').evaluateAll((cards) =>
      cards.map((c) => c.getBoundingClientRect().toJSON() as { x: number; y: number; width: number; height: number })
    );
    expect(boxes[2].y).toBe(boxes[0].y); // three cards on the first row
    const midY = boxes[1].y + boxes[1].height / 2;

    await page.mouse.move(boxes[1].x + boxes[1].width / 2, midY);
    await page.mouse.down();

    // The gap after card 2 (position 3) would move card 1.
    await dragTo(page, boxes[2].x + boxes[2].width - 10, midY);
    await expect.poll(() => armedPositions(page)).toEqual(['3']);

    // The gap after card 1 (position 2): dropping there changes nothing.
    await dragTo(page, boxes[1].x + boxes[1].width - 10, midY);
    await expect.poll(() => armedPositions(page)).toEqual([]);

    // The gap before card 0 (position 0) would move it.
    await dragTo(page, boxes[0].x + 10, midY);
    await expect.poll(() => armedPositions(page)).toEqual(['0']);

    // The gap before card 1 (position 1): dropping there changes nothing.
    await dragTo(page, boxes[1].x + 10, midY);
    await expect.poll(() => armedPositions(page)).toEqual([]);

    await page.mouse.up();
    console.log('SUCCESS: only drop zones that would move the card light up');
  });
});
