import { ROOT_CONTEXT, trace, SpanKind } from "@opentelemetry/api";
import { GameId } from "../domain-types.js";
import { GameState } from "../GameState.js";
import { IncompatibleStateVersionError } from "../port-persist-state/types.js";
import { EventApplication, MissedEvents } from "../port-spine/events/types.js";
import { markCurrentSpanAsError } from "../tracing_util.js";
import { log } from "../log.js";
import { CardReturnedDispatchDeps, dispatchSpineEventForGame } from "./cardReturnedDispatch.js";
import { judgeMissedReturns } from "./missedReturns.js";

const tracer = trace.getTracer("mtg-deck-shuffler");

/**
 * Brings a game up to date with the events its table accepted while it wasn't listening.
 * They are judged together, because a later event can undo an earlier one: a card returned
 * and then played again is still on the table.
 *
 * Stops at the first return that fails to apply and answers `applied: false`, so the table
 * delivers the lot again.
 */
export async function catchUpGameWithTable(
  gameId: GameId,
  spineTableId: string,
  gameSeatId: string | undefined,
  seenEventIds: Set<string>,
  deps: CardReturnedDispatchDeps,
  missed: MissedEvents
): Promise<EventApplication> {
  return tracer.startActiveSpan(
    "sse catch-up",
    {
      kind: SpanKind.CONSUMER,
      attributes: {
        "game.game_id": String(gameId),
        "table.slug": spineTableId,
        "seat.id": gameSeatId,
        "spine.last_applied_seq": missed.appliedThrough,
        "catch_up.since_table_began": missed.sinceTheTableBegan,
        "catch_up.event_count": missed.events.length,
      },
    },
    ROOT_CONTEXT,
    async (span): Promise<EventApplication> => {
      try {
        const persistedGame = await deps.persistStatePort.retrieve(gameId);
        if (!persistedGame) {
          markCurrentSpanAsError("game not found");
          return { applied: true };
        }
        const game = await GameState.fromPersistedGameState(persistedGame, deps.cardRepository);

        const { returns, invalidCount } = judgeMissedReturns(missed, gameSeatId, game.getCards());
        span.setAttributes({
          "catch_up.returns_seen": returns.length,
          "catch_up.returns_outstanding": returns.filter((r) => r.verdict === "outstanding").length,
          "catch_up.returns_failed": 0,
          "catch_up.invalid_count": invalidCount,
        });
        if (invalidCount > 0) {
          log.warn("spine sse: passed over invalid events while catching up", {
            "game.game_id": String(gameId),
            "table.slug": spineTableId,
            "catch_up.invalid_count": invalidCount,
          });
        }

        for (const missedReturn of returns) {
          const { applied } = await dispatchSpineEventForGame(gameId, spineTableId, gameSeatId, seenEventIds, deps, missedReturn.event, {
            verdict: missedReturn.verdict,
            cardLocation: missedReturn.card?.location.type,
            catchUpContext: trace.setSpan(ROOT_CONTEXT, span),
          });
          if (!applied) {
            span.setAttribute("catch_up.returns_failed", 1);
            markCurrentSpanAsError("a missed return could not be applied");
            return { applied: false };
          }
        }
        return { applied: true };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        markCurrentSpanAsError(message, {
          error: true,
          "exception.type": error instanceof Error ? error.name : typeof error,
          "exception.message": message,
        });
        log.error("spine sse: catch-up failed", { "game.game_id": String(gameId), "table.slug": spineTableId }, error);
        return { applied: error instanceof IncompatibleStateVersionError };
      } finally {
        span.end();
      }
    }
  );
}
