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
import { Deck } from "../../src/types.js";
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
  let deck: Deck;

  beforeEach(async () => {
    tableId = `table-${randomUUID()}`;
    spine = createFakeSpineTable();
    bus = new FakeSpineEventsAdapter(spine);
    seat = { tableId, seatId: SEAT_ID, playerName: "Jess" };
    cardRepository = new InMemoryCardRepositoryAdapter();
    persistStatePort = new InMemoryPersistStateAdapter(cardRepository);
    deck = fc.sample(deckWithOneCommander.filter((d) => d.cards.length >= 8), { numRuns: 1 })[0];
    gameId = await startGame();
  });

  afterEach(() => {
    closeGame();
    spine.close();
  });

  async function startGame(): Promise<number> {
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

  async function takeBackInShuffler(card: GameCard): Promise<void> {
    await bus.announceCardReturned(seat, card);
    spine.publish(bus.sentEvents.at(-1)!.event);
    await change((g) => g.moveByGameCardIndex(card.gameCardIndex, "Hand"));
  }

  function seatJoinedEvent(commander: GameCard): unknown {
    return { name: "seat.joined", schemaVersion: 2, payload: { commanders: [{ card: { instanceId: commander.cardInstanceId } }] } };
  }

  /** Sends one more return, of a card that is on the table, and waits for it: everything before it has been dealt with. */
  async function allDelivered(): Promise<void> {
    const marker = await playFromHand();
    returnFromTable(marker);
    await waitUntil(async () => (await locationOf(marker)) === "LookAt");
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

  test("arrives for a commander, which reached the table when its player sat down", async () => {
    const commander = (await game()).listCommanders()[0];
    spine.publish(seatJoinedEvent(commander));

    returnFromTable(commander);
    await openGame();

    await waitUntil(async () => (await locationOf(commander)) === "LookAt");
  });

  test("arrives once when the table said it twice, and the game keeps where it got to", async () => {
    const card = await playFromHand();
    returnFromTable(card);
    returnFromTable(card);

    await openGame();
    await waitUntil(async () => (await locationOf(card)) === "LookAt");
    await change((g) => g.moveByGameCardIndex(card.gameCardIndex, "Hand"));
    closeGame();
    await openGame();
    await allDelivered();

    expect(await locationOf(card)).toBe("Hand");
    expect(spine.lastEventIdsSeen()).toEqual([0, 3]);
  });

  describe("stays where it is when", () => {
    test("the card was played again since", async () => {
      const card = await playFromHand();
      returnFromTable(card);
      await takeBackInShuffler(card);
      await play(card);

      await openGame();
      await allDelivered();
      expect(await locationOf(card)).toBe("Table");
    });

    test("the player took it back from the Shuffler", async () => {
      const card = await playFromHand();
      returnFromTable(card);
      await takeBackInShuffler(card);

      await openGame();
      await allDelivered();
      expect(await locationOf(card)).toBe("Hand");
    });

    test("the player took it back and the Spine never heard", async () => {
      const card = await playFromHand();
      returnFromTable(card);
      await change((g) => g.moveByGameCardIndex(card.gameCardIndex, "Hand"));

      await openGame();
      await allDelivered();
      expect(await locationOf(card)).toBe("Hand");
    });

    test("the card was played again during a gap, after the game had applied other returns", async () => {
      await openGame();
      const first = await playFromHand();
      const second = await playFromHand();
      returnFromTable(first);
      await waitUntil(async () => (await locationOf(first)) === "LookAt");
      closeGame();

      returnFromTable(second);
      await takeBackInShuffler(second);
      await play(second);
      await openGame();
      await allDelivered();
      expect(await locationOf(second)).toBe("Table");
    });

    test("the return came from the game this one restarted, in the same seat", async () => {
      const oldCard = await playFromHand();
      const oldCommander = (await game()).listCommanders()[0];
      spine.publish(seatJoinedEvent(oldCommander));
      returnFromTable(oldCard);
      returnFromTable(oldCommander);

      gameId = await startGame();
      const sameIndex = (await game()).getCards()[oldCard.gameCardIndex];
      await change((g) => g.moveByGameCardIndex(sameIndex.gameCardIndex, "Hand").playCard(sameIndex.gameCardIndex));
      await openGame();
      await allDelivered();

      expect(await locationOf(sameIndex)).toBe("Table");
      expect(await locationOf((await game()).listCommanders()[0])).toBe("CommandZone");
    });

    test("it is another player's card, returned before this game sat down", async () => {
      const card = await playFromHand();
      spine.publish(
        cardReturnedEvent(tableId, card.gameCardIndex, card.card.cardDefinitionId, {
          payload: { card: { cardDefinitionId: card.card.cardDefinitionId }, gameCardIndex: card.gameCardIndex, seat: "seat-of-someone-else" },
        })
      );

      await openGame();
      await allDelivered();
      expect(await locationOf(card)).toBe("Table");
    });
  });
});
