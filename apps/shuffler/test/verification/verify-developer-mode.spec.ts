
import { test, expect } from '@playwright/test';
import { seedGame } from './seedGame.js';

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:3001';

test.setTimeout(90000);

async function setupGame(page: any): Promise<string> {
  const gameId = await seedGame(page);
  await page.goto(`${BASE_URL}/game/${gameId}`);
  return gameId;
}

test.describe('Developer Mode', () => {

  test('debug info is hidden by default (no dev mode cookie)', async ({ page }) => {
    await setupGame(page);

    await expect(page.locator('body')).not.toHaveClass(/dev-mode/);

    // Open the menu, then assert the debug block is not shown.
    await page.locator('#menu-toggle').click();
    await expect(page.locator('#game-menu-panel')).toHaveCSS('opacity', '1');

    await expect(page.locator('.menu-debug')).not.toBeVisible();

    console.log('SUCCESS: debug info hidden without dev mode');
  });

  test('hitting /dontdie reveals debug info in the menu', async ({ page }) => {
    // Enter dev mode via the secret URL, then start a game.
    await page.goto(`${BASE_URL}/dontdie`);

    await setupGame(page);

    await expect(page.locator('body')).toHaveClass(/dev-mode/);

    await page.locator('#menu-toggle').click();
    await expect(page.locator('#game-menu-panel')).toHaveCSS('opacity', '1');

    // The debug block and the exit link are now visible.
    await expect(page.locator('.menu-debug')).toBeVisible();
    await expect(page.locator('.menu-debug .game-id')).toBeVisible();
    await expect(page.locator('.exit-dev-mode')).toBeVisible();

    console.log('SUCCESS: dev mode reveals debug info');
  });

  test('debug info survives a game-state swap while in dev mode', async ({ page }) => {
    await page.goto(`${BASE_URL}/dontdie`);

    await setupGame(page);

    // Draw a card to trigger a #game-container swap.
    await page.locator('button.draw-button').click();

    await expect(page.locator('body')).toHaveClass(/dev-mode/);
    await page.locator('#menu-toggle').click();
    await expect(page.locator('#game-menu-panel')).toHaveCSS('opacity', '1');
    await expect(page.locator('.menu-debug')).toBeVisible();

    console.log('SUCCESS: dev mode survives swaps');
  });

  test('Exit dev mode link returns to normal', async ({ page }) => {
    await page.goto(`${BASE_URL}/dontdie`);

    await setupGame(page);
    await expect(page.locator('body')).toHaveClass(/dev-mode/);

    await page.locator('#menu-toggle').click();
    await expect(page.locator('#game-menu-panel')).toHaveCSS('opacity', '1');

    await page.locator('.exit-dev-mode').click();

    // Back on a game page (redirected via referer), no longer in dev mode.
    await expect(page.locator('body')).not.toHaveClass(/dev-mode/);

    await page.locator('#menu-toggle').click();
    await expect(page.locator('#game-menu-panel')).toHaveCSS('opacity', '1');
    await expect(page.locator('.menu-debug')).not.toBeVisible();

    console.log('SUCCESS: exit dev mode link works');
  });

  test('a link to the new tabletop appears beside Go to Table, only in dev mode', async ({ page }) => {
    const gameId = await seedGame(page, undefined, { tableName: 'Dev Links', playerName: 'Jess' });
    const oldTabletopLink = page.locator('.go-to-table-button');
    const newTabletopLink = page.locator('.go-to-shared-tabletop-button');

    await page.goto(`${BASE_URL}/game/${gameId}`);
    await expect(oldTabletopLink).toBeVisible();
    await expect(newTabletopLink).toBeHidden();

    await page.goto(`${BASE_URL}/dontdie`);
    await page.goto(`${BASE_URL}/game/${gameId}`);
    await expect(oldTabletopLink).toBeVisible();
    await expect(newTabletopLink).toBeVisible();

    const oldHref = await oldTabletopLink.getAttribute('href');
    expect(oldHref).toContain('/t/');
    await expect(newTabletopLink).toHaveAttribute('href', oldHref!.replace('/t/', '/tt/'));

    const drawn = page.waitForResponse((response) => response.url().includes('/draw/'));
    await page.locator('button.draw-button').click();
    await drawn;
    await expect(newTabletopLink).toBeVisible();
  });
});
