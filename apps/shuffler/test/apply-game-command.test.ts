import { describe, test, expect } from "@jest/globals";
import * as fc from "fast-check";
import { applyGameCommand } from "../src/apply-game-command.js";
import { InMemoryPersistStateAdapter } from "../src/port-persist-state/InMemoryPersistStateAdapter.js";
import { InMemoryCardRepositoryAdapter } from "../src/port-card-repository/InMemoryCardRepositoryAdapter.js";
import { GameStatus } from "../src/domain-types.js";
import { CardRepositoryPort } from "../src/port-card-repository/types.js";
import { GameState } from "../src/GameState.js";
import { deckWithOneCommander, createTestPersistedGameState } from "./generators.js";

async function setUp(status: GameStatus = GameStatus.Active) {
  const cardRepository: CardRepositoryPort = new InMemoryCardRepositoryAdapter();
  const persistStatePort = new InMemoryPersistStateAdapter(cardRepository);
  const deck = fc.sample(deckWithOneCommander, { numRuns: 1 })[0];
  await cardRepository.saveCards([...deck.cards, ...deck.commanders]);

  const gameId = 1;
  await persistStatePort.save(createTestPersistedGameState(gameId, deck, status));

  return { persistStatePort, cardRepository, gameId };
}

describe("applyGameCommand", () => {
  test("returns not-found for an unknown gameId", async () => {
    const { persistStatePort, cardRepository } = await setUp();

    const outcome = await applyGameCommand({ persistStatePort, cardRepository }, 999999, undefined, () => {});

    expect(outcome.kind).toBe("not-found");
  });

  test("applies the mutation and persists it", async () => {
    const { persistStatePort, cardRepository, gameId } = await setUp();

    const outcome = await applyGameCommand({ persistStatePort, cardRepository }, gameId, undefined, (game) => {
      const card = game.listLibrary()[0];
      game.moveByGameCardIndex(card.gameCardIndex, "LookAt");
    });

    expect(outcome.kind).toBe("applied");
    if (outcome.kind === "applied") {
      expect(outcome.game.listLookAt().length).toBe(1);
    }

    const reloaded = await persistStatePort.retrieve(gameId);
    const reloadedGame = await GameState.fromPersistedGameState(reloaded!, cardRepository);
    expect(reloadedGame.listLookAt().length).toBe(1);
  });

  test("passes through whatHappened returned by mutate", async () => {
    const { persistStatePort, cardRepository, gameId } = await setUp();

    const outcome = await applyGameCommand({ persistStatePort, cardRepository }, gameId, undefined, (game) => {
      return game.shuffle();
    });

    expect(outcome.kind).toBe("applied");
    if (outcome.kind === "applied") {
      expect(outcome.whatHappened?.shuffling).toBe(true);
    }
  });

  test("whatHappened is undefined when mutate doesn't return one", async () => {
    const { persistStatePort, cardRepository, gameId } = await setUp();

    const outcome = await applyGameCommand({ persistStatePort, cardRepository }, gameId, undefined, (game) => {
      const card = game.listLibrary()[0];
      game.moveByGameCardIndex(card.gameCardIndex, "Hand");
    });

    expect(outcome.kind).toBe("applied");
    if (outcome.kind === "applied") {
      expect(outcome.whatHappened).toBeUndefined();
    }
  });

  test("returns not-active for a game that has ended", async () => {
    const { persistStatePort, cardRepository, gameId } = await setUp(GameStatus.Ended);

    const outcome = await applyGameCommand({ persistStatePort, cardRepository }, gameId, undefined, () => {});

    expect(outcome.kind).toBe("not-active");
  });

  test("returns version-conflict when expectedVersion is stale, without applying the mutation", async () => {
    const { persistStatePort, cardRepository, gameId } = await setUp();

    // advance the game's version by one prior command
    await applyGameCommand({ persistStatePort, cardRepository }, gameId, undefined, (game) => {
      const card = game.listLibrary()[0];
      game.moveByGameCardIndex(card.gameCardIndex, "LookAt");
    });

    let mutateCalled = false;
    const outcome = await applyGameCommand({ persistStatePort, cardRepository }, gameId, 0, () => {
      mutateCalled = true;
    });

    expect(outcome.kind).toBe("version-conflict");
    expect(mutateCalled).toBe(false);
  });

  test("propagates an error thrown by mutate, without persisting", async () => {
    const { persistStatePort, cardRepository, gameId } = await setUp();

    await expect(
      applyGameCommand({ persistStatePort, cardRepository }, gameId, undefined, () => {
        throw new Error("boom");
      })
    ).rejects.toThrow("boom");

    const reloaded = await persistStatePort.retrieve(gameId);
    expect(reloaded?.events.length).toBe(0);
  });

  test("chooses what to announce before the change, and announces it once the change is saved", async () => {
    const { persistStatePort, cardRepository, gameId } = await setUp();
    const calls: string[] = [];

    await applyGameCommand(
      { persistStatePort, cardRepository },
      gameId,
      undefined,
      (game) => {
        calls.push("change");
        game.moveByGameCardIndex(game.listLibrary()[0].gameCardIndex, "LookAt");
      },
      (game) => {
        calls.push(`choose, with ${game.listLookAt().length} in Look At`);
        return async () => {
          const saved = await persistStatePort.retrieve(gameId);
          calls.push(`announce, with ${saved!.events.length} saved`);
        };
      }
    );

    expect(calls).toEqual(["choose, with 0 in Look At", "change", "announce, with 1 saved"]);
  });

  test("announces nothing when the change is refused", async () => {
    const { persistStatePort, cardRepository, gameId } = await setUp();
    let announced = false;

    await expect(
      applyGameCommand(
        { persistStatePort, cardRepository },
        gameId,
        undefined,
        () => {
          throw new Error("no such move");
        },
        () => async () => {
          announced = true;
        }
      )
    ).rejects.toThrow("no such move");

    expect(announced).toBe(false);
  });

  test("propagates an error thrown while announcing; the change stays saved", async () => {
    const { persistStatePort, cardRepository, gameId } = await setUp();

    await expect(
      applyGameCommand(
        { persistStatePort, cardRepository },
        gameId,
        undefined,
        (game) => {
          game.moveByGameCardIndex(game.listLibrary()[0].gameCardIndex, "LookAt");
        },
        () => async () => {
          throw new Error("network exploded");
        }
      )
    ).rejects.toThrow("network exploded");

    const reloaded = await persistStatePort.retrieve(gameId);
    expect(reloaded?.events.length).toBe(1);
  });
});
