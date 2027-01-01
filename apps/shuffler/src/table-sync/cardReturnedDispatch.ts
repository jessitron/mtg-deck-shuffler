import { Context, context, propagation, ROOT_CONTEXT, trace, SpanKind, SpanStatusCode } from "@opentelemetry/api";
import { GameId } from "../domain-types.js";
import { PersistStatePort } from "../port-persist-state/types.js";
import { CardRepositoryPort } from "../port-card-repository/types.js";
import { applyGameCommand } from "../apply-game-command.js";
import { validateIncomingEvent } from "../port-spine/events/incomingEventValidation.js";
import { markCurrentSpanAsError } from "../tracing_util.js";
import { broadcastGameStateUpdated } from "./gameSubscriptionRegistry.js";
import { EventApplication } from "../port-spine/events/types.js";
import { log } from "../log.js";
import { CardReturnedPayload, ReturnVerdict } from "./missedReturns.js";

const tracer = trace.getTracer("mtg-deck-shuffler");

/** Nothing more will change by seeing this event again. */
const APPLIED: EventApplication = { applied: true };

function isEnvelopeLike(value: unknown): value is { name: string; traceparent?: unknown } {
  return typeof value === "object" && value !== null && "name" in value && typeof (value as { name: unknown }).name === "string";
}

/** The event names a card outside this game's decklist. Seeing it again won't help. */
class NoSuchCardError extends Error {
  constructor(
    readonly gameCardIndex: number,
    readonly totalCards: number
  ) {
    super(`card.returned names card ${gameCardIndex}, and the game has ${totalCards} cards`);
    this.name = "NoSuchCardError";
  }
}

export interface CardReturnedDispatchDeps {
  persistStatePort: PersistStatePort;
  cardRepository: CardRepositoryPort;
}

/** What catching up already worked out about a return that arrived late. */
export interface MissedReturnContext {
  verdict: ReturnVerdict;
  cardLocation?: string;
  /** Parent for the receiving span: a replayed envelope carries no `traceparent`. */
  catchUpContext: Context;
}

/**
 * Dispatches one event received over a game's Spine SSE subscription. Every kind gets
 * the receiving span, matching the fleet's SSE event standard
 * (`apps/tabletop/CLAUDE.md`, and `apps/tabletop/src/server/spineEventDispatch.ts` — the
 * first consumer of that standard, this is the second). Continues the trace from the
 * broadcast envelope's `traceparent` (injected fresh at publish time by the Spine's
 * `Table#broadcast`) as a CHILD span — one Honeycomb trace covering the Tabletop's portal
 * drag through the Spine to this move into Look At, not an unlinked new one.
 *
 * Resolves with `applied: true` once the event has been fully handled and confirmed to
 * have actually landed — applied, or correctly passed over as a duplicate/other-seat/
 * self-initiated/invalid event, or one naming a card this game doesn't have. Resolves with
 * `applied: false` when the apply itself threw, so the table delivers that event again rather
 * than it being silently skipped.
 */
export async function dispatchSpineEventForGame(
  gameId: GameId,
  spineTableId: string,
  gameSeatId: string | undefined,
  seenEventIds: Set<string>,
  deps: CardReturnedDispatchDeps,
  event: unknown,
  missed?: MissedReturnContext
): Promise<EventApplication> {
  if (!isEnvelopeLike(event)) return APPLIED;

  const traceparent = typeof event.traceparent === "string" ? event.traceparent : undefined;
  const parentContext = traceparent ? propagation.extract(ROOT_CONTEXT, { traceparent }) : (missed?.catchUpContext ?? ROOT_CONTEXT);

  return context.with(parentContext, () =>
    tracer.startActiveSpan(
      `sse subscription: ${event.name}`,
      {
        kind: SpanKind.CONSUMER,
        attributes: {
          "event.name": event.name,
          "game.game_id": String(gameId),
          "table.slug": spineTableId,
        },
      },
      async (span): Promise<EventApplication> => {
        try {
          if (event.name !== "card.returned") return APPLIED;

          const result = validateIncomingEvent<CardReturnedPayload>(event, "card.returned");
          if (!result.ok) {
            span.setAttribute("card_return.outcome", "invalid");
            log.warn("spine sse: card.returned event failed validation", {
              "game.game_id": String(gameId),
              "table.slug": spineTableId,
              "card_return.error": result.error,
            });
            return APPLIED;
          }
          const { envelope } = result;
          span.setAttribute("event.id", envelope.id);
          span.setAttribute("seat.id", envelope.payload.seat);
          span.setAttributes({
            "card_return.missed": missed !== undefined,
            "spine.seq": envelope.seq,
            "game.game_card_index": envelope.payload.gameCardIndex,
            "card.instance_id": envelope.payload.card.instanceId,
            "card.location": missed?.cardLocation,
          });

          if (envelope.payload.seat !== gameSeatId) {
            span.setAttribute("card_return.outcome", "other-seat");
            return APPLIED;
          }

          // The Shuffler's own Return/Put-in-Hand/Put-on-Top/Put-on-Bottom actions apply the
          // move locally *and* send this same card.returned to the Spine (so the Tabletop can
          // poof the shape) — which the Spine then broadcasts straight back over this same
          // subscription. `occurredIn` says which ship actually built the event: "shuffler"
          // means we already applied it before sending, so this arrival is just our own echo.
          if (envelope.occurredIn === "shuffler") {
            span.setAttribute("card_return.outcome", "self-initiated");
            return APPLIED;
          }

          if (seenEventIds.has(envelope.id)) {
            span.setAttribute("card_return.outcome", "duplicate");
            return APPLIED;
          }

          if (missed && missed.verdict !== "outstanding") {
            span.setAttribute("card_return.outcome", missed.verdict);
            return APPLIED;
          }

          // An error here means the event never actually landed — saying so keeps the table
          // delivering it again, instead of it being skipped for good.
          let applyThrew = false;
          await tracer.startActiveSpan(
            "move returned card to Look At",
            {
              kind: SpanKind.INTERNAL,
              attributes: {
                "event.id": envelope.id,
                "event.name": envelope.name,
                "game.game_id": String(gameId),
                "table.slug": spineTableId,
                "card.definition_id": envelope.payload.card.cardDefinitionId,
                "card.source": envelope.payload.card.cardSource ?? "scryfall",
                "game.game_card_index": envelope.payload.gameCardIndex,
                "seat.id": envelope.payload.seat,
              },
            },
            async (doingSpan) => {
              try {
                const outcome = await applyGameCommand(deps, gameId, undefined, (game) => {
                  const { gameCardIndex } = envelope.payload;
                  if (!game.findCardByIndex(gameCardIndex)) throw new NoSuchCardError(gameCardIndex, game.getCards().length);
                  game.moveByGameCardIndex(gameCardIndex, "LookAt", undefined, "returned", envelope.seq);
                });

                if (outcome.kind === "applied") {
                  seenEventIds.add(envelope.id);
                  span.setAttribute("card_return.outcome", "applied");
                  broadcastGameStateUpdated(gameId);
                } else {
                  span.setAttribute("card_return.outcome", outcome.kind);
                  markCurrentSpanAsError(`card.returned could not be applied: ${outcome.kind}`, {
                    "card_return.outcome": outcome.kind,
                  });
                  log.error("spine sse: card.returned could not be applied", {
                    "game.game_id": String(gameId),
                    "table.slug": spineTableId,
                    "card_return.outcome": outcome.kind,
                  });
                }
              } catch (error) {
                if (error instanceof NoSuchCardError) {
                  const noSuchCard = {
                    "card_return.outcome": "no-such-card",
                    "game.game_card_index": error.gameCardIndex,
                    "game.total_cards": error.totalCards,
                  };
                  span.setAttributes({ ...noSuchCard, error: true });
                  span.setStatus({ code: SpanStatusCode.ERROR, message: error.message });
                  markCurrentSpanAsError(error.message, { ...noSuchCard, error: true });
                  log.error("spine sse: passed over a card.returned for a card this game doesn't have", {
                    "game.game_id": String(gameId),
                    "table.slug": spineTableId,
                    "event.id": envelope.id,
                    ...noSuchCard,
                  });
                  return;
                }
                applyThrew = true;
                span.setAttribute("card_return.outcome", "error");
                markCurrentSpanAsError(error instanceof Error ? error.message : String(error));
                log.error("spine sse: card.returned dispatch failed", { "game.game_id": String(gameId), "table.slug": spineTableId, "event.id": envelope.id }, error);
              } finally {
                doingSpan.end();
              }
            }
          );
          return applyThrew ? { applied: false } : APPLIED;
        } finally {
          span.end();
        }
      }
    )
  );
}
