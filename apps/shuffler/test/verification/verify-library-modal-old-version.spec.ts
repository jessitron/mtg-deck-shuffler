import { test, expect } from '@playwright/test';
import Database from 'better-sqlite3';
import { seedPrep, startGame } from './seedGame.js';

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:3001';

test.setTimeout(90000);

// A save in an older format is planted by rewriting the stored version in the
// server's own SQLite file; no route will save one.
function ageSaves(gameId: string, prepId: string): void {
  const dbPath = process.env.VERIFY_DB_PATH;
  if (!dbPath) throw new Error('VERIFY_DB_PATH is unset; run this spec through ./verify.sh');
  const db = new Database(dbPath);
  try {
    db.prepare("UPDATE game_states SET state = json_set(state, '$.version', 11), version = 11 WHERE id = ?").run(gameId);
    db.prepare("UPDATE game_preps SET prep = json_set(prep, '$.version', 2), version = 2 WHERE id = ?").run(Number(prepId));
  } finally {
    db.close();
  }
}

test.describe('Library modals on a save in an older format', () => {
  test('answer 410 Gone with the too-old message, not a 500', async ({ page }) => {
    const prepId = await seedPrep(page);
    const gameId = await startGame(page, prepId);
    ageSaves(gameId, prepId);

    const gameModal = await page.request.get(`${BASE_URL}/library-modal/${gameId}`);
    expect(gameModal.status()).toBe(410);
    expect(await gameModal.text()).toContain('older, incompatible format');

    const prepModal = await page.request.get(`${BASE_URL}/prep-library-modal/${prepId}`);
    expect(prepModal.status()).toBe(410);
    expect(await prepModal.text()).toContain('older, incompatible format');
  });
});
