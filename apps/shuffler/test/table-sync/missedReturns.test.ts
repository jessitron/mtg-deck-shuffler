import { describe, test, expect, beforeEach, afterEach } from "@jest/globals";
import * as fc from "fast-check";
import { randomUUID } from "node:crypto";
import { InMemoryPersistStateAdapter } from "../../src/port-persist-state/InMemoryPersistStateAdapter.js";
import { InMemoryCardRepositoryAdapter } from "../../src/port-card-repository/InMemoryCardRepositoryAdapter.js";
import { GameCard, GameState } from "../../src/GameState.js";
import { applyGameCommand } from "../../src/apply-game-command.js";
import { ensureGameSpineSubscription, getGameSubscriptionRegistry } from "../../src/table-sync/gameSubscriptionRegistry.js";
import { FakeSpineEventsAdapter } from "../../src/port-spine/events/FakeSpineEventsAdapter.js";
import { TableSeat } from "../../src/port-spine/events/types.js";
import { deckWithOneCommander } from "../generators.js";
import { createFakeSpineTable, cardReturnedEvent, waitUntil, FakeSpineTable } from "../port-spine/events/FakeSpineTable.js";

const SEAT_ID = "seat-0000001";
let nextGameId = 910000;

describe("a card returned from the table while the Shuffler isn't listening", () => {
  let tableId: string;
  let spine: FakeSpineTable;
  let bus: FakeSpineEventsAdapter;
  let seat: TableSeat;
  let cardRepository: InMemoryCardRepositoryAdapter;
  let persistStatePort: InMemoryPersistStateAdapter;
  let gameId: number;

  beforeEach(async () => {
    tableId = `table-${randomUUID()}`;
    spine = createFakeSpineTable();
    bus = new FakeSpineEventsAdapter(spine);
    seat = { tableId, seatId: SEAT_ID, playerName: "Jess" };
    cardRepository = new InMemoryCardRepositoryAdapter();
    persistStatePort = new InMemoryPersistStateAdapter(cardRepository);
    gameId = await startGame();
  });

  afterEach(() => {
    closeGame();
    spine.close();
  });

  async function startGame(): Promise<number> {
    const deck = fc.sample(deckWithOneCommander.filter((d) => d.cards.length >= 2), { numRuns: 1 })[0];
    await cardRepository.saveCards([...deck.cards, ...deck.commanders]);
    const id = nextGameId++;
    const tableInfo = { tableName: "table", playerName: "Jess", seatId: SEAT_ID, spineTableId: tableId, spineSeatNumber: 1 };
    await persistStatePort.save(GameState.newGame(id, 1, 1, deck, undefined, tableInfo).startGame().toPersistedGameState());
    return id;
  }

  async function game(): Promise<GameState> {
    return GameState.fromPersistedGameState((await persistStatePort.retrieve(gameId))!, cardRepository);
  }

  async function locationOf(card: GameCard): Promise<string> {
    return (await game()).getCards()[card.gameCardIndex].location.type;
  }

  async function change(mutate: (game: GameState) => void): Promise<void> {
    await applyGameCommand({ persistStatePort, cardRepository }, gameId, undefined, mutate);
  }

  async function openGame(): Promise<void> {
    const connectionsBefore = spine.connectionCount();
    const persisted = (await persistStatePort.retrieve(gameId))!;
    ensureGameSpineSubscription(gameId, tableId, SEAT_ID, persisted.events, { persistStatePort, cardRepository }, bus);
    await waitUntil(() => spine.connectionCount() === connectionsBefore + 1);
  }

  function closeGame(): void {
    getGameSubscriptionRegistry().get(String(gameId))?.subscription.stop();
    getGameSubscriptionRegistry().delete(String(gameId));
  }

  async function playFromHand(): Promise<GameCard> {
    const card = (await game()).listHand()[0];
    await play(card);
    return card;
  }

  async function play(card: GameCard): Promise<void> {
    await bus.announceCardPlayed(seat, card, false);
    spine.publish(bus.sentEvents.at(-1)!.event);
    await change((g) => g.playCard(card.gameCardIndex));
  }

  function returnFromTable(card: GameCard): void {
    spine.publish(cardReturnedEvent(tableId, card.gameCardIndex, card.card.cardDefinitionId));
  }

  test("arrives on the reconnect of a game that has heard nothing since it opened", async () => {
    await openGame();
    const card = await playFromHand();
    closeGame();
    await openGame();

    spine.dropConnections();
    returnFromTable(card);

    await waitUntil(async () => (await locationOf(card)) === "LookAt");
  });

  test("arrives when a game that never applied a return is reopened", async () => {
    await openGame();
    const card = await playFromHand();
    closeGame();

    returnFromTable(card);
    await openGame();

    await waitUntil(async () => (await locationOf(card)) === "LookAt");
  });
});
