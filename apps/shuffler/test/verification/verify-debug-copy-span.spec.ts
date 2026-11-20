import { test, expect } from '@playwright/test';
import { seedGame } from './seedGame.js';

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:3001';
const FAKE_CLIPBOARD_FAILURE = 'fake clipboard refused the write';

test.setTimeout(90000);

interface ExportedSpan {
  name: string;
  attributes: { key: string; value: Record<string, unknown> }[];
  status?: { code?: number };
}

function spansIn(body: string): ExportedSpan[] {
  const payload = JSON.parse(body);
  return (payload.resourceSpans ?? []).flatMap((rs: any) => (rs.scopeSpans ?? []).flatMap((ss: any) => ss.spans ?? []));
}

function attribute(span: ExportedSpan, key: string): unknown {
  const value = span.attributes.find((a) => a.key === key)?.value;
  return value && Object.values(value)[0];
}

test('a failed debug Copy JSON is recorded as an error span', async ({ page }) => {
  // A fake clipboard that refuses every write, installed before any page script runs.
  await page.addInitScript((message) => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: () => Promise.reject(new Error(message)) },
    });
  }, FAKE_CLIPBOARD_FAILURE);

  // Catch the browser's trace exports here, so nothing leaves the machine.
  const exportedSpans: ExportedSpan[] = [];
  await page.route('**/v1/traces', async (route) => {
    exportedSpans.push(...spansIn(route.request().postData() ?? '{}'));
    await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });

  page.on('dialog', (dialog) => dialog.accept());

  await page.goto(`${BASE_URL}/dontdie`);
  const gameId = await seedGame(page);
  await page.goto(`${BASE_URL}/game/${gameId}`);

  const tracingOn = await page.evaluate(() => !!(window as any).Hny && !document.documentElement.innerHTML.includes('initHoneycombTracing("undefined"'));
  test.skip(!tracingOn, 'browser tracing has no API key in this run (no .be)');

  await page.locator('#menu-toggle').click();
  await page.locator('#debug-state-button').click();
  await page.locator('#debug-copy-json-button').click();

  await expect
    .poll(() => exportedSpans.map((s) => s.name), { timeout: 20000 })
    .toContain('copy debug state to clipboard');

  const span = exportedSpans.find((s) => s.name === 'copy debug state to clipboard')!;
  expect(attribute(span, 'error')).toBe(true);
  expect(attribute(span, 'exception.message')).toBe(FAKE_CLIPBOARD_FAILURE);
  expect(span.status?.code).toBe(2);
});
