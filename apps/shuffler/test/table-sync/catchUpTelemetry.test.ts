import { afterAll, beforeAll, expect, test } from "@jest/globals";
import * as fc from "fast-check";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { Context, context, ContextManager, ROOT_CONTEXT, SpanKind, SpanStatusCode, trace } from "@opentelemetry/api";
import { BasicTracerProvider, InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { InMemoryPersistStateAdapter } from "../../src/port-persist-state/InMemoryPersistStateAdapter.js";
import { InMemoryCardRepositoryAdapter } from "../../src/port-card-repository/InMemoryCardRepositoryAdapter.js";
import { GameCard, GameState } from "../../src/GameState.js";
import { catchUpGameWithTable } from "../../src/table-sync/catchUpWithTable.js";
import { deckWithOneCommander } from "../generators.js";
import { cardReturnedEvent } from "../port-spine/events/FakeSpineTable.js";

class AsyncContext implements ContextManager {
  private readonly storage = new AsyncLocalStorage<Context>();
  active = () => this.storage.getStore() ?? ROOT_CONTEXT;
  with = (next: Context, fn: any, self?: any, ...args: any[]) => this.storage.run(next, () => fn.apply(self, args));
  bind = <T>(_context: Context, target: T) => target;
  enable = () => this;
  disable = () => this;
}

const exporter = new InMemorySpanExporter();
beforeAll(() => {
  context.setGlobalContextManager(new AsyncContext());
  trace.setGlobalTracerProvider(new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] }));
});
afterAll(() => {
  trace.disable();
  context.disable();
});

const SEAT_ID = "seat-0000001";
const TABLE_ID = "table-1";

async function catchUp(eventsFor: (cards: readonly GameCard[]) => Array<Record<string, unknown>>, alter: (persisted: any) => void = () => {}) {
  const cardRepository = new InMemoryCardRepositoryAdapter();
  const persistStatePort = new InMemoryPersistStateAdapter(cardRepository);
  const deck = fc.sample(deckWithOneCommander.filter((d) => d.cards.length >= 8), { numRuns: 1 })[0];
  await cardRepository.saveCards([...deck.cards, ...deck.commanders]);
  const game = GameState.newGame(1, 1, 1, deck, undefined, { tableName: "table", playerName: "Jess", seatId: SEAT_ID, spineTableId: TABLE_ID }).startGame();
  const inHand = [...game.listHand()];
  for (const card of inHand.slice(0, 3)) game.playCard(card.gameCardIndex);
  const persisted = game.toPersistedGameState();
  alter(persisted);
  await persistStatePort.save(persisted);

  const events = eventsFor(inHand).map((event, i) => ({ ...event, seq: i + 1, traceparent: undefined }));
  exporter.reset();
  const answer = await trace.getTracer("test").startActiveSpan("page load", async (pageLoad) => {
    try {
      return await catchUpGameWithTable(1, TABLE_ID, SEAT_ID, new Set(), { persistStatePort, cardRepository }, { events, appliedThrough: 0, sinceTheTableBegan: true });
    } finally {
      pageLoad.end();
    }
  });
  const spans = exporter.getFinishedSpans();
  return { answer, spans, catchUpSpan: spans.find((s) => s.name === "sse catch-up")!, returnSpans: spans.filter((s) => s.name === "sse subscription: card.returned") };
}

const played = (card: GameCard) => ({ name: "card.played", payload: { card: { instanceId: card.cardInstanceId } } });
const returned = (card: GameCard) => cardReturnedEvent(TABLE_ID, card.gameCardIndex, card.card.cardDefinitionId);
const returnedByInstance = (card: GameCard, instanceId: string) => {
  const event = returned(card);
  return { ...event, payload: { ...event.payload, card: { ...event.payload.card, instanceId } } };
};

test("a catch-up is its own trace, and says what became of every return to this seat", async () => {
  const { answer, catchUpSpan, returnSpans } = await catchUp(([a, b, c, inHand]) => [
    returned(a),
    played(a),
    returned(a),
    returned(a),
    played(b),
    returned(b),
    played(b),
    returnedByInstance(c, randomUUID()),
    played(inHand),
    returned(inHand),
    { name: "card.played", payload: {} },
  ]);

  expect(answer).toEqual({ applied: true });
  expect(catchUpSpan.parentSpanContext).toBeUndefined();
  expect(catchUpSpan.kind).toBe(SpanKind.CONSUMER);
  expect(catchUpSpan.attributes).toMatchObject({
    "seat.id": SEAT_ID,
    "spine.last_applied_seq": 0,
    "catch_up.since_table_began": true,
    "catch_up.event_count": 11,
    "catch_up.returns_seen": 6,
    "catch_up.returns_outstanding": 1,
    "catch_up.returns_failed": 0,
    "catch_up.invalid_count": 1,
  });
  expect(returnSpans.map((s) => s.attributes["card_return.outcome"])).toEqual([
    "never-arrived",
    "superseded",
    "applied",
    "played-again",
    "another-game",
    "already-home",
  ]);
  for (const span of returnSpans) {
    expect(span.parentSpanContext?.spanId).toBe(catchUpSpan.spanContext().spanId);
    expect(span.attributes["card_return.missed"]).toBe(true);
  }
});

test("a return that can't be applied stops the catch-up, so the later ones aren't recorded ahead of it", async () => {
  const { answer, catchUpSpan, returnSpans } = await catchUp(
    ([a, b]) => [played(a), played(b), returned(a), returned(b)],
    (persisted) => {
      const library = persisted.gameCards.filter((c: any) => c.location.type === "Hand");
      library[1].location = library[0].location;
    }
  );

  expect(answer).toEqual({ applied: false });
  expect(catchUpSpan.status.code).toBe(SpanStatusCode.ERROR);
  expect(catchUpSpan.attributes["catch_up.returns_failed"]).toBe(1);
  expect(returnSpans.map((s) => s.attributes["card_return.outcome"])).toEqual(["error"]);
});

test("a return naming a card this game doesn't have is an error on both its spans, and the catch-up goes on", async () => {
  const { answer, spans, catchUpSpan, returnSpans } = await catchUp(([a, b]) => {
    const impossible = returnedByInstance(a, a.cardInstanceId!);
    return [played(a), played(b), { ...impossible, payload: { ...impossible.payload, gameCardIndex: 9999 } }, returned(b)];
  });

  expect(answer).toEqual({ applied: true });
  expect(returnSpans.map((s) => s.attributes["card_return.outcome"])).toEqual(["no-such-card", "applied"]);
  const [moveSpan] = spans.filter((s) => s.name === "move returned card to Look At");
  for (const span of [returnSpans[0], moveSpan]) {
    expect(span.status.code).toBe(SpanStatusCode.ERROR);
    expect(span.attributes).toMatchObject({ error: true, "card_return.outcome": "no-such-card", "game.game_card_index": 9999, "game.total_cards": expect.any(Number) });
  }
  expect(catchUpSpan.status.code).toBe(SpanStatusCode.UNSET);
  expect(catchUpSpan.attributes["catch_up.returns_failed"]).toBe(0);
});
