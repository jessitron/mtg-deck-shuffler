import { test, expect } from '@playwright/test';

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:3001';

test.setTimeout(90000);

test.describe('Look At', () => {
  test('the "Look at" button moves the top card of the library into the Look At section', async ({ page }) => {
    await page.goto(`${BASE_URL}/dontdie`);
    await page.goto(`${BASE_URL}/`);
    await page.locator('.right-nav a', { hasText: 'yo!' }).click();
    await expect(page).toHaveURL(/\/game\/[a-z]+-[a-z]+-\d+/);

    const lookAtButton = page.locator('#look-at-button');
    await expect(lookAtButton).toHaveText('Look at');
    await expect(page.locator('#look-at-area .card-container')).toHaveCount(0);

    await lookAtButton.click();

    await expect(page.locator('#look-at-area .card-container')).toHaveCount(1);
    await expect(page.locator('#look-at-area button', { hasText: 'Put in Hand' })).toHaveCount(1);
  });
});
