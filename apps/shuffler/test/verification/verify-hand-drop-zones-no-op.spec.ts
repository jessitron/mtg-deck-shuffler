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

    // The gap before card 1 (position 1) and after it (position 2): dropping there changes nothing.
    await page.mouse.move(boxes[1].x + 10, midY, { steps: 10 });
    await expect.poll(() => armedPositions(page)).toEqual([]);
    await page.mouse.move(boxes[1].x + boxes[1].width - 10, midY, { steps: 10 });
    await expect.poll(() => armedPositions(page)).toEqual([]);

    // The gap after card 2 (position 3) would move it.
    await page.mouse.move(boxes[2].x + boxes[2].width - 10, midY, { steps: 10 });
    await expect.poll(() => armedPositions(page)).toEqual(['3']);

    await page.mouse.up();
    console.log('SUCCESS: only drop zones that would move the card light up');
  });
});
