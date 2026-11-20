import { expect, type Locator } from '@playwright/test';

// A button htmx swaps in is visible a settle-delay before htmx wires up its hx-post.
// A click in that window does nothing, so wait for htmx to finish processing the element.
export async function expectHtmxProcessed(element: Locator): Promise<void> {
  await expect
    .poll(() => element.evaluate((el) => Boolean((el as any)['htmx-internal-data']?.initHash)))
    .toBe(true);
}
