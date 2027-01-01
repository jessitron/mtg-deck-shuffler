import { describe, test, expect, afterEach } from "@jest/globals";
import * as fc from "fast-check";
import { randomUUID } from "node:crypto";
import { InMemoryPersistStateAdapter } from "../../src/port-persist-state/InMemoryPersistStateAdapter.js";
import { InMemoryCardRepositoryAdapter } from "../../src/port-card-repository/InMemoryCardRepositoryAdapter.js";
import { CardRepositoryPort } from "../../src/port-card-repository/types.js";
import { GameState } from "../../src/GameState.js";
import { deckWithOneCommander, createTestPersistedGameState } from "../generators.js";
import { GameId, GameStatus } from "../../src/domain-types.js";
import { PersistedGameState } from "../../src/port-persist-state/types.js";
import { ensureGameSpineSubscription, getGameSubscriptionRegistry } from "../../src/table-sync/gameSubscriptionRegistry.js";
import { createFakeSpineTable, cardReturnedEvent, waitUntil, FakeSpineTable } from "../port-spine/events/FakeSpineTable.js";
import { FakeSpineEventsAdapter } from "../../src/port-spine/events/FakeSpineEventsAdapter.js";

let nextGameId = 900000;

/** A disk that is full for a while. */
class SometimesFullPersistStateAdapter extends InMemoryPersistStateAdapter {
  private failuresLeft = 0;

  failNextSaves(count: number): void {
    this.failuresLeft = count;
  }

  override async save(psg: PersistedGameState): Promise<GameId> {
    if (this.failuresLeft > 0) {
      this.failuresLeft--;
      throw new Error("database or disk is full");
    }
    return super.save(psg);
  }
}

async function setUp(spineTableId: string) {
  const cardRepository: CardRepositoryPort = new InMemoryCardRepositoryAdapter();
  const persistStatePort = new SometimesFullPersistStateAdapter(cardRepository);
  // At least 2 non-commander cards — the reconnect test needs a second library card to return.
  const deck = fc.sample(deckWithOneCommander.filter((d) => d.cards.length >= 2), { numRuns: 1 })[0];
  await cardRepository.saveCards([...deck.cards, ...deck.commanders]);

  const gameId = nextGameId++;
  await persistStatePort.save({ ...createTestPersistedGameState(gameId, deck, GameStatus.Active), spineTableId });

  return { persistStatePort, cardRepository, gameId };
}

/** A second game sharing the persistStatePort + cardRepository + Spine table, for cross-seat tests. */
async function setUpSecondGame(persistStatePort: InMemoryPersistStateAdapter, cardRepository: CardRepositoryPort, spineTableId: string) {
  const deck = fc.sample(deckWithOneCommander.filter((d) => d.cards.length >= 2), { numRuns: 1 })[0];
  await cardRepository.saveCards([...deck.cards, ...deck.commanders]);

  const gameId = nextGameId++;
  await persistStatePort.save({ ...createTestPersistedGameState(gameId, deck, GameStatus.Active), spineTableId });

  return { gameId };
}

async function loadGame(persistStatePort: InMemoryPersistStateAdapter, cardRepository: CardRepositoryPort, gameId: number): Promise<GameState> {
  const persisted = await persistStatePort.retrieve(gameId);
  return GameState.fromPersistedGameState(persisted!, cardRepository);
}

async function putOnTable(persistStatePort: InMemoryPersistStateAdapter, cardRepository: CardRepositoryPort, gameId: number, gameCardIndex: number): Promise<void> {
  const game = await loadGame(persistStatePort, cardRepository, gameId);
  game.moveByGameCardIndex(gameCardIndex, "Hand").playCard(gameCardIndex);
  await persistStatePort.save(game.toPersistedGameState());
}

describe("the Shuffler's Spine SSE subscriber + registry", () => {
  let fakeTable: FakeSpineTable | undefined;
  let openGameIds: number[] = [];

  afterEach(() => {
    for (const gameId of openGameIds) {
      getGameSubscriptionRegistry().get(String(gameId))?.subscription.stop();
    }
    openGameIds = [];
    fakeTable?.close();
    fakeTable = undefined;
  });

  test(
    "a card.returned.v2 arrival moves the identified card into Look At",
    async () => {
      fakeTable = createFakeSpineTable();
      const tableId = `table-${randomUUID()}`;

      const { persistStatePort, cardRepository, gameId } = await setUp(tableId);
      const gameBefore = await loadGame(persistStatePort, cardRepository, gameId);
      const libraryCard = gameBefore.listLibrary()[0];

      ensureGameSpineSubscription(gameId, tableId, "seat-0000001", [], { persistStatePort, cardRepository }, new FakeSpineEventsAdapter(fakeTable));
      openGameIds.push(gameId);
      await waitUntil(() => fakeTable!.connectionCount() === 1);

      fakeTable.publish(cardReturnedEvent(tableId, libraryCard.gameCardIndex, libraryCard.card.cardDefinitionId));

      await waitUntil(async () => (await loadGame(persistStatePort, cardRepository, gameId)).listLookAt().length === 1);
      const gameAfter = await loadGame(persistStatePort, cardRepository, gameId);
      expect(gameAfter.listLookAt()[0].gameCardIndex).toBe(libraryCard.gameCardIndex);
    },
    10000
  );

  test(
    "dedups the same event id delivered twice: one move to Look At",
    async () => {
      fakeTable = createFakeSpineTable();
      const tableId = `table-${randomUUID()}`;

      const { persistStatePort, cardRepository, gameId } = await setUp(tableId);
      const gameBefore = await loadGame(persistStatePort, cardRepository, gameId);
      const libraryCard = gameBefore.listLibrary()[0];

      ensureGameSpineSubscription(gameId, tableId, "seat-0000001", [], { persistStatePort, cardRepository }, new FakeSpineEventsAdapter(fakeTable));
      openGameIds.push(gameId);
      await waitUntil(() => fakeTable!.connectionCount() === 1);

      const event = cardReturnedEvent(tableId, libraryCard.gameCardIndex, libraryCard.card.cardDefinitionId);
      fakeTable.publish(event);
      await waitUntil(async () => (await loadGame(persistStatePort, cardRepository, gameId)).listLookAt().length === 1);

      fakeTable.publish(event);
      await new Promise((r) => setTimeout(r, 150)); // give a would-be second move time to land

      const gameAfter = await loadGame(persistStatePort, cardRepository, gameId);
      expect(gameAfter.listLookAt()).toHaveLength(1);
    },
    10000
  );

  test.each(["card.moved", "card.tapped", "card.untapped", "card.brought-to-front", "card.transformed", "card.turned-face-down", "card.turned-face-up", "table.created", "card.sang-a-song"])(
    "passes over %s, which the Shuffler doesn't use: the game is untouched, the next return lands, and the Spine isn't asked for it again",
    async (name) => {
      fakeTable = createFakeSpineTable();
      const tableId = `table-${randomUUID()}`;

      const { persistStatePort, cardRepository, gameId } = await setUp(tableId);
      const eventsBefore = (await persistStatePort.retrieve(gameId))!.events.length;
      const gameBefore = await loadGame(persistStatePort, cardRepository, gameId);
      const [namedByIt, returned] = gameBefore.listLibrary();

      ensureGameSpineSubscription(gameId, tableId, "seat-0000001", [], { persistStatePort, cardRepository }, new FakeSpineEventsAdapter(fakeTable));
      openGameIds.push(gameId);
      await waitUntil(() => fakeTable!.connectionCount() === 1);

      const unused = () => cardReturnedEvent(tableId, namedByIt.gameCardIndex, namedByIt.card.cardDefinitionId, { name, schemaVersion: 7 });
      fakeTable.publish(unused());
      fakeTable.publish(cardReturnedEvent(tableId, returned.gameCardIndex, returned.card.cardDefinitionId));
      await waitUntil(async () => (await loadGame(persistStatePort, cardRepository, gameId)).listLookAt().length > 0);

      const after = await persistStatePort.retrieve(gameId);
      expect((await loadGame(persistStatePort, cardRepository, gameId)).listLookAt().map((c) => c.gameCardIndex)).toEqual([returned.gameCardIndex]);
      expect(after!.events).toHaveLength(eventsBefore + 1);
      expect(fakeTable.connectionsAcceptedCount()).toBe(1);

      fakeTable.publish(unused());
      await new Promise((r) => setTimeout(r, 20));
      fakeTable.dropConnections();
      await waitUntil(() => fakeTable!.connectionsAcceptedCount() === 2);
      expect(fakeTable.lastEventIdsSeen()).toEqual([0, 3]);
    },
    10000
  );

  test(
    "reconnects after a dropped connection and catches up on an event published while disconnected",
    async () => {
      fakeTable = createFakeSpineTable();
      const tableId = `table-${randomUUID()}`;

      const { persistStatePort, cardRepository, gameId } = await setUp(tableId);
      const gameBefore = await loadGame(persistStatePort, cardRepository, gameId);
      const [firstCard, secondCard] = gameBefore.listLibrary();
      await putOnTable(persistStatePort, cardRepository, gameId, secondCard.gameCardIndex);

      ensureGameSpineSubscription(gameId, tableId, "seat-0000001", [], { persistStatePort, cardRepository }, new FakeSpineEventsAdapter(fakeTable));
      openGameIds.push(gameId);
      await waitUntil(() => fakeTable!.connectionCount() === 1);
      expect(fakeTable.lastEventIdsSeen()).toEqual([0]); // nothing applied yet: everything from the start of the log

      fakeTable.publish(cardReturnedEvent(tableId, firstCard.gameCardIndex, firstCard.card.cardDefinitionId));
      await waitUntil(async () => (await loadGame(persistStatePort, cardRepository, gameId)).listLookAt().length === 1);

      fakeTable.dropConnections();
      // Published while the subscriber has no live connection — the Spine's stream has
      // this stored regardless, so it's available for the next connect to replay.
      fakeTable.publish(cardReturnedEvent(tableId, secondCard.gameCardIndex, secondCard.card.cardDefinitionId));

      await waitUntil(() => fakeTable!.connectionCount() === 1); // reconnected on its own
      await waitUntil(async () => (await loadGame(persistStatePort, cardRepository, gameId)).listLookAt().length === 2);

      const gameAfter = await loadGame(persistStatePort, cardRepository, gameId);
      const lookAtIndexes = gameAfter.listLookAt().map((gc) => gc.gameCardIndex);
      expect(lookAtIndexes).toContain(firstCard.gameCardIndex);
      expect(lookAtIndexes).toContain(secondCard.gameCardIndex);

      // The reconnect sent back the seq of the first (already-applied) event.
      const seqsSeen = fakeTable.lastEventIdsSeen();
      expect(seqsSeen).toHaveLength(2);
      expect(seqsSeen[1]).toBe(1);
    },
    10000
  );

  test(
    "a live return whose save fails isn't lost: it lands on the next try, and so does the one right behind it",
    async () => {
      fakeTable = createFakeSpineTable();
      const tableId = `table-${randomUUID()}`;

      const { persistStatePort, cardRepository, gameId } = await setUp(tableId);
      const [firstCard, secondCard] = (await loadGame(persistStatePort, cardRepository, gameId)).listLibrary();
      await putOnTable(persistStatePort, cardRepository, gameId, firstCard.gameCardIndex);
      await putOnTable(persistStatePort, cardRepository, gameId, secondCard.gameCardIndex);

      ensureGameSpineSubscription(gameId, tableId, "seat-0000001", [], { persistStatePort, cardRepository }, new FakeSpineEventsAdapter(fakeTable));
      openGameIds.push(gameId);

      fakeTable.publish({ name: "card.tapped" });
      persistStatePort.failNextSaves(1);
      fakeTable.publish(cardReturnedEvent(tableId, firstCard.gameCardIndex, firstCard.card.cardDefinitionId));
      fakeTable.publish(cardReturnedEvent(tableId, secondCard.gameCardIndex, secondCard.card.cardDefinitionId));

      const lookedAt = async () => (await loadGame(persistStatePort, cardRepository, gameId)).listLookAt().map((c) => c.gameCardIndex);
      await waitUntil(async () => (await lookedAt()).includes(secondCard.gameCardIndex));
      expect(await lookedAt()).toEqual([firstCard.gameCardIndex, secondCard.gameCardIndex]);
    },
    10000
  );

  test.each([
    ["live", false],
    ["missed", true],
  ])(
    "a %s return naming a card this game doesn't have is passed over, and the next return lands without a reconnect",
    async (_when, missed) => {
      fakeTable = createFakeSpineTable();
      const tableId = `table-${randomUUID()}`;

      const { persistStatePort, cardRepository, gameId } = await setUp(tableId);
      await putOnTable(persistStatePort, cardRepository, gameId, 0);
      const game = await loadGame(persistStatePort, cardRepository, gameId);
      const card = game.getCards()[0];
      const impossible = cardReturnedEvent(tableId, game.getCards().length, card.card.cardDefinitionId, {
        payload: { card: { cardDefinitionId: card.card.cardDefinitionId, instanceId: card.cardInstanceId }, gameCardIndex: game.getCards().length, seat: "seat-0000001", fromZone: "battlefield" },
      });
      const follow = () => {
        ensureGameSpineSubscription(gameId, tableId, "seat-0000001", [], { persistStatePort, cardRepository }, new FakeSpineEventsAdapter(fakeTable!));
        openGameIds.push(gameId);
      };

      if (!missed) follow();
      fakeTable.publish({ name: "card.played", payload: { card: { instanceId: card.cardInstanceId } } });
      fakeTable.publish(impossible);
      if (missed) follow();
      await new Promise((r) => setTimeout(r, 50));
      fakeTable.publish(cardReturnedEvent(tableId, card.gameCardIndex, card.card.cardDefinitionId));

      await waitUntil(async () => (await loadGame(persistStatePort, cardRepository, gameId)).listLookAt().length === 1);
      expect(fakeTable.connectionsAcceptedCount()).toBe(1);
    },
    10000
  );

  test(
    "a card.returned.v2 for another seat on the same table is ignored: only the matching game's Shuffler applies it",
    async () => {
      fakeTable = createFakeSpineTable();
      const tableId = `table-${randomUUID()}`;

      const { persistStatePort, cardRepository, gameId: ownGameId } = await setUp(tableId);
      const { gameId: otherGameId } = await setUpSecondGame(persistStatePort, cardRepository, tableId);
      const gameBefore = await loadGame(persistStatePort, cardRepository, ownGameId);
      const libraryCard = gameBefore.listLibrary()[0];

      ensureGameSpineSubscription(ownGameId, tableId, "seat-owner", [], { persistStatePort, cardRepository }, new FakeSpineEventsAdapter(fakeTable));
      openGameIds.push(ownGameId);
      ensureGameSpineSubscription(otherGameId, tableId, "seat-other", [], { persistStatePort, cardRepository }, new FakeSpineEventsAdapter(fakeTable));
      openGameIds.push(otherGameId);
      await waitUntil(() => fakeTable!.connectionCount() === 2);

      fakeTable.publish(
        cardReturnedEvent(tableId, libraryCard.gameCardIndex, libraryCard.card.cardDefinitionId, {
          initiator: { seatId: "seat-owner", playerName: "Jess" },
          payload: { card: { cardDefinitionId: libraryCard.card.cardDefinitionId }, gameCardIndex: libraryCard.gameCardIndex, seat: "seat-owner", fromZone: "battlefield" },
        })
      );

      await waitUntil(async () => (await loadGame(persistStatePort, cardRepository, ownGameId)).listLookAt().length === 1);
      const otherGameAfter = await loadGame(persistStatePort, cardRepository, otherGameId);
      expect(otherGameAfter.listLookAt()).toHaveLength(0);
    },
    10000
  );

  test(
    "a card.returned.v2 the Shuffler sent itself (occurredIn: 'shuffler') is a no-op when the Spine echoes it back — the Return button's own send already applied the move locally",
    async () => {
      fakeTable = createFakeSpineTable();
      const tableId = `table-${randomUUID()}`;

      const { persistStatePort, cardRepository, gameId } = await setUp(tableId);
      const gameBefore = await loadGame(persistStatePort, cardRepository, gameId);
      const libraryCard = gameBefore.listLibrary()[0];

      ensureGameSpineSubscription(gameId, tableId, "seat-0000001", [], { persistStatePort, cardRepository }, new FakeSpineEventsAdapter(fakeTable));
      openGameIds.push(gameId);
      await waitUntil(() => fakeTable!.connectionCount() === 1);

      // Mirrors buildCardReturnedEvent (src/port-tabletop/types.ts) — every event the
      // Shuffler itself builds and sends carries occurredIn: "shuffler".
      fakeTable.publish(cardReturnedEvent(tableId, libraryCard.gameCardIndex, libraryCard.card.cardDefinitionId, { occurredIn: "shuffler" }));
      await new Promise((r) => setTimeout(r, 150)); // give a would-be apply time to land

      const gameAfter = await loadGame(persistStatePort, cardRepository, gameId);
      expect(gameAfter.listLookAt()).toHaveLength(0);
    },
    10000
  );

  test(
    "opens the game's Spine subscription idempotently: a second call with no new game.section hit opens no second connection",
    async () => {
      fakeTable = createFakeSpineTable();
      const tableId = `table-${randomUUID()}`;

      const { persistStatePort, cardRepository, gameId } = await setUp(tableId);

      ensureGameSpineSubscription(gameId, tableId, "seat-0000001", [], { persistStatePort, cardRepository }, new FakeSpineEventsAdapter(fakeTable));
      openGameIds.push(gameId);
      await waitUntil(() => fakeTable!.connectionsAcceptedCount() === 1);

      ensureGameSpineSubscription(gameId, tableId, "seat-0000001", [], { persistStatePort, cardRepository }, new FakeSpineEventsAdapter(fakeTable));
      await new Promise((r) => setTimeout(r, 150)); // give a would-be second connection time to land

      expect(fakeTable.connectionsAcceptedCount()).toBe(1);
      expect(getGameSubscriptionRegistry().get(String(gameId))?.spineTableId).toBe(tableId);
    },
    10000
  );

  test(
    "a game resumed after its Spine subscription was fully torn down still resumes from its last applied seq (ticket 05's durable seed)",
    async () => {
      fakeTable = createFakeSpineTable();
      const tableId = `table-${randomUUID()}`;

      const { persistStatePort, cardRepository, gameId } = await setUp(tableId);
      const gameBefore = await loadGame(persistStatePort, cardRepository, gameId);
      const [firstCard, secondCard] = gameBefore.listLibrary();
      await putOnTable(persistStatePort, cardRepository, gameId, secondCard.gameCardIndex);

      ensureGameSpineSubscription(gameId, tableId, "seat-0000001", [], { persistStatePort, cardRepository }, new FakeSpineEventsAdapter(fakeTable));
      openGameIds.push(gameId);
      await waitUntil(() => fakeTable!.connectionCount() === 1);

      fakeTable.publish(cardReturnedEvent(tableId, firstCard.gameCardIndex, firstCard.card.cardDefinitionId));
      await waitUntil(async () => (await loadGame(persistStatePort, cardRepository, gameId)).listLookAt().length === 1);

      // Full teardown — every browser tab closed, registry entry gone — not a mid-stream drop.
      getGameSubscriptionRegistry().get(String(gameId))?.subscription.stop();
      getGameSubscriptionRegistry().delete(String(gameId));
      openGameIds = openGameIds.filter((id) => id !== gameId);

      // Published while nobody is subscribed — the Spine keeps it regardless.
      fakeTable.publish(cardReturnedEvent(tableId, secondCard.gameCardIndex, secondCard.card.cardDefinitionId));

      // A resumed game (server restart, or every tab closed then a new one opened) starts a
      // fresh subscription, seeded from the highest `spineSeq` recorded in the persisted
      // game's own event log — the durable seed from ticket 05.
      const persistedAfterFirst = await persistStatePort.retrieve(gameId);
      ensureGameSpineSubscription(gameId, tableId, "seat-0000001", persistedAfterFirst!.events, { persistStatePort, cardRepository }, new FakeSpineEventsAdapter(fakeTable));
      openGameIds.push(gameId);
      await waitUntil(() => fakeTable!.connectionCount() === 1);

      expect(fakeTable.lastEventIdsSeen()[1]).toBe(1);

      await waitUntil(async () => (await loadGame(persistStatePort, cardRepository, gameId)).listLookAt().length === 2);
      const gameAfter = await loadGame(persistStatePort, cardRepository, gameId);
      const lookAtIndexes = gameAfter.listLookAt().map((gc) => gc.gameCardIndex);
      expect(lookAtIndexes).toContain(firstCard.gameCardIndex);
      expect(lookAtIndexes).toContain(secondCard.gameCardIndex);
    },
    10000
  );
});
