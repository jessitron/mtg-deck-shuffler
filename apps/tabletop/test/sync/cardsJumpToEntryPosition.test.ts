// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import type { MtgCardShape } from "../../src/shared/mtgCardShape";
import { aCommanderGameInProgress, aGameInProgress } from "./domainCommands";
import { dragAlong, dragTo, letGo, pickUp } from "./playerActions";
import { startSimulatedTable, type SimulatedTable } from "./simulatedTable";
import { startSimulation, type Simulation } from "./simulation";
import { IN_FLIGHT_MS } from "./syncInvariants";
import { FRAME_MS } from "./simulatedTime";
import { playedCardId, zoneId } from "./tableSetting";

/**
 * `cards-jump-to-entry-position` (`notes/RESEARCH-cards-jump-to-entry-position.md`), caught by the
 * card-jump hunt (`cardJumpHunt.test.ts`), test batching, connections racing. Shrunk trace:
 *
 *   ann goes away · ann picks up ann's card0 · ann's link takes 20ms, give or take 5 ·
 *   ann drags along 1 point to +0,-18 · ann comes back · ann goes away ·
 *   cy goes away, the server hears 2161ms late · (the end: everyone comes back, ann's tab is
 *   stranded, and after a few seconds ann reloads it)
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

  table.advance(IN_FLIGHT_MS);
  expect(table.stranded()).toEqual(["ann"]);
  table.reload("ann");
  expect(table.quiesce()).toBe(true);
  expect(cardOf(table.client("ann").store.allRecords(), card).y).toBe(arrived.y);
  expect(table.invariants.violations()).toEqual([
    expect.stringContaining(`card jump: ann's tab #2 sees ${card} y go from ${moved.y} back to ${arrived.y}, where it arrived on the table, with no new arrival`),
  ]);
});

/**
 * Another path, caught by the card-jump hunt, browser batching. Shrunk trace:
 *
 *   ann goes away · ann comes back · bo's card0 goes back to its library ·
 *   ann drags bo's card0 to its graveyard · advance 5000ms · (the end: ann's Editor has
 *   crashed, ann reloads)
 *
 * It failed the hunt until O5 forgave crashed tabs. The replay:
 *   SYNC_REPLAY='{"seed":1700115996,"path":"11:0:4:8:17:8:9:10:10","replayPath":"CBCCDBDACBEGEA3:VVF"}'
 *
 * What happens: the removal hasn't reached ann's tab when she grabs bo's card0, and the pointer
 * lands on card1, which lies on top of it. The card that moves is card1. When the removal lands,
 * tldraw's drag-and-drop timer reads the missing card0 and the Editor crashes (`FINDINGS.md`).
 * The crash marks the store possibly corrupted, and the sync client sends nothing from a
 * corrupted store, so the drag's moves stay in the tab. Alone at the table, ann syncs once a
 * second, so the whole drag was still waiting. She sees tldraw's crash screen and reloads; card1
 * is back where it landed. With another player present (30 syncs a second) the drag goes out
 * frame by frame and only the last frame is lost.
 *
 * O5 forgives a crashed tab's losses: the player can see it isn't syncing.
 */
it("cards-jump-to-entry-position: a crashed Editor sends nothing more, so a solo player's drag is lost on reload", async () => {
  sim = startSimulation({ seed: 0, batching: "browser" });
  table = startSimulatedTable(sim, { maxMessageChars: 4_096 });
  await aGameInProgress(table);
  const card = playedCardId(1, 1);
  const arrived = cardOf(table.syncTable.records(), card);

  table.goAway("ann", 0);
  table.comeBack("ann", false);
  await table.writeOnServer([{ kind: "remove", id: playedCardId(1, 0) }]);
  const ann = table.editorClient("ann");
  const graveyard = ann.editor().getShapePageBounds(zoneId("graveyard", 1))!;
  expect(dragTo(ann, playedCardId(1, 0), graveyard.center, 4, () => table.advance(FRAME_MS))).toBe(true);
  table.advance(5_000);

  expect(table.crashed()).toEqual(["ann"]);
  expect(ann.store.isPossiblyCorrupted()).toBe(true);
  const moved = cardOf(ann.store.allRecords(), card);
  expect(moved.x).not.toBe(arrived.x);
  expect(cardOf(table.syncTable.records(), card).x).toBe(arrived.x);

  table.reload("ann");
  expect(table.quiesce()).toBe(true);
  expect(cardOf(table.client("ann").store.allRecords(), card).x).toBe(arrived.x);
  expect(table.invariants.violations()).toEqual([]);
});

/**
 * A flicker, caught by the prod-shaped hunt. Shrunk trace:
 *
 *   everyone's network drops · ann drags ann's card0 along 1 point to +0,-18 ·
 *   everyone's network comes back · advance 16ms
 *
 * The pointer lands on card1, on top of card0. Letting go, `onTranslateEnd` nudges card1's x;
 * that write waits for the next frame. The connect reply lands first: `didReconnect` puts back
 * the store as the server has it and re-applies the changes the sync client holds, which don't
 * include the waiting write. Card1's x goes back to where it arrived. The frame then pushes the
 * write, and when the server acknowledges it, x comes back. It lasts one round trip.
 */
it("cards-jump-to-entry-position, for a moment: a drop's last write, waiting for its frame when the connect reply lands, flickers back until the server acknowledges it", async () => {
  sim = startSimulation({ seed: 0, batching: "browser", stepsPerFrame: 2 });
  table = startSimulatedTable(sim, { maxMessageChars: 4_096 });
  await aCommanderGameInProgress(table);
  const card = playedCardId(0, 1);
  const arrived = cardOf(table.syncTable.records(), card);

  for (const n of ["ann", "bo", "cy"]) table.goAway(n, 30_000);
  const ann = table.editorClient("ann");
  expect(pickUp(ann, playedCardId(0, 0))).toBe(true);
  dragAlong(ann, [{ x: 0, y: -18 }], () => table.advance(FRAME_MS));
  letGo(ann);
  table.invariants.observeTabs();
  const dropped = cardOf(ann.store.allRecords(), card);
  expect(dropped.x).not.toBe(arrived.x);
  for (const n of ["ann", "bo", "cy"]) table.comeBack(n, false);

  const xs: number[] = [];
  for (let i = 0; i < 10; i++) {
    table.advance(FRAME_MS / 2);
    xs.push(cardOf(ann.store.allRecords(), card).x);
  }
  expect(xs).toContain(arrived.x);
  expect(xs.at(-1)).toBe(dropped.x);
  expect(table.notes().join("\n")).toContain(`ann's tab: the connect reply moves ${card}`);

  expect(table.quiesce()).toBe(true);
  table.invariants.checkFlickers("at the end");
  expect(table.invariants.violations()).toEqual([]);
  expect(table.invariants.flickers()).toEqual([expect.stringContaining(`card jump: ann's tab sees ${card} x go from ${dropped.x} back to ${arrived.x}`)]);
});
