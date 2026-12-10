// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import type { MtgCardShape } from "../../src/shared/mtgCardShape";
import { aGameInProgress } from "./domainCommands";
import { dragAlong, pickUp } from "./playerActions";
import { startSimulatedTable, type SimulatedTable } from "./simulatedTable";
import { startSimulation, type Simulation } from "./simulation";
import { playedCardId } from "./tableSetting";

/**
 * `cards-jump-to-entry-position` (`notes/RESEARCH-cards-jump-to-entry-position.md`), caught by the
 * card-jump hunt (`cardJumpHunt.test.ts`), test batching, connections racing. Shrunk trace:
 *
 *   ann goes away · ann picks up ann's card0 · ann's link takes 20ms, give or take 5 ·
 *   ann drags along 1 point to +0,-18 · ann comes back · ann goes away ·
 *   cy goes away, the server hears 2161ms late · (the end: everyone comes back, ann's tab is
 *   stranded, ann reloads it)
 *
 * Replay it in the hunt:
 *   SYNC_REPLAY='{"seed":1135864168,"path":"298:0:3:4:8:9:13:14:4:13:15:15:17:15:15:14:14:14:14:14:17:14:14:15:17:16:17:17:16:16:16:17:16:17","replayPath":"CADAFAIACACAjA/////F:VV9D"}'
 * (it needs `forgiveStuckTabs` off to fail, as it was when caught).
 *
 * What happens: ann moves a card while her network is down. Her network comes back, drops, and
 * comes back; her connections race, and the server hands her session to a stale socket. Her tab's
 * socket is open, so it looks online, but its connect reply went to the stale socket and it waits
 * for one forever (session-id trust, `FINDINGS.md`). The move sits in her tab, never sent. Nobody
 * else sees it. When ann reloads, the table loads from the server, and the card is back where it
 * landed on the Stack. A reload is a fresh load, so no "card moved by remote change" span fires.
 *
 * This passes while tldraw and `server.ts` behave this way: a fix makes it fail.
 */
let sim: Simulation;
let table: SimulatedTable;

afterEach(() => {
  table.end();
  sim.end();
});

const cardOf = (records: Iterable<any>, id: string) => [...records].find((r) => r.id === id) as MtgCardShape;

it("cards-jump-to-entry-position: a tab stranded without knowing it loses its player's moves on reload, and the card goes back to where it arrived", async () => {
  sim = startSimulation({ seed: 0, batching: "test" });
  table = startSimulatedTable(sim, { maxMessageChars: 4_096, opensRace: true });
  await aGameInProgress(table);
  const card = playedCardId(0, 1);
  const arrived = cardOf(table.syncTable.records(), card);

  table.goAway("ann", 0);
  const ann = table.editorClient("ann");
  expect(pickUp(ann, playedCardId(0, 0))).toBe(true);
  table.network.setLatency("ann", 20, 5);
  dragAlong(ann, [{ x: 0, y: -18 }], () => table.advance(16));
  table.comeBack("ann", false);
  table.goAway("ann", 0);
  table.goAway("cy", 2161);

  table.network.heal();
  table.comeBack("ann", false);
  table.comeBack("cy", false);
  expect(table.quiesce()).toBe(true);

  expect(table.stranded()).toEqual(["ann"]);
  expect(table.client("ann").sync.isConnectedToRoom).toBe(false);
  const moved = cardOf(table.client("ann").store.allRecords(), card);
  expect(moved.y).not.toBe(arrived.y);
  expect(cardOf(table.syncTable.records(), card).y).toBe(arrived.y);
  expect(table.invariants.violations()).toEqual([]);

  table.reload("ann");
  expect(table.quiesce()).toBe(true);
  expect(cardOf(table.client("ann").store.allRecords(), card).y).toBe(arrived.y);
  expect(table.invariants.violations()).toEqual([
    expect.stringContaining(`card jump: ann's tab #2 sees ${card} y go from ${moved.y} back to ${arrived.y}, where it arrived on the table, with no new arrival`),
  ]);
});
