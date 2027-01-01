import { GameCard } from "../../domain-types.js";
import {
  EventEnvelope,
  buildCardPlayedEvent,
  buildCardPlayedFaceDownEvent,
  buildCardReturnedEvent,
  buildCardDiscardedEvent,
} from "../../port-tabletop/types.js";
import { log } from "../../log.js";
import { OpenSpineStream, SpineFrame, SpineStreamHandlers } from "./HttpSpineStreamGateway.js";
import { SpineEventsPort, TableEventListener, TableEventStream, TableSeat } from "./types.js";

/** Delay before the first reconnect attempt. */
const RECONNECT_DELAY_MS = 250;
/** Doubled on each consecutive failed connection attempt, capped here — a Spine outage shouldn't turn every open game into a connection-attempt storm against it. */
const MAX_RECONNECT_DELAY_MS = 5_000;

/** The Spine assigns `seq` on append and stamps it on every broadcast envelope. */
function extractSeq(value: unknown): number | undefined {
  if (typeof value !== "object" || value === null || !("seq" in value)) return undefined;
  const seq = (value as { seq: unknown }).seq;
  return typeof seq === "number" ? seq : undefined;
}

/**
 * The translation between the Shuffler's domain and the event envelopes the fleet publishes
 * (`contracts/`), both ways.
 *
 * Going out: a `GameCard` at a `TableSeat` becomes a `card.played` / `card.returned` /
 * `card.discarded` envelope. Coming in: "deliver me this table's events, resuming from what
 * I applied" becomes a stream of connection attempts, each carrying a `Last-Event-ID`
 * cursor that this class maintains from the `seq` on the events it delivered and the
 * listener's plain applied/not-applied answer. `seq`-as-reconnect-cursor stops here; above
 * this line nobody counts frames or reconnects.
 *
 * Subclasses supply only *transport* — the real one over HTTP through gateways, the fake one
 * in memory — so both go through the identical translation and a test watching the fake
 * sees exactly the bytes the Spine would have seen.
 */
export abstract class SpineEventsAdapter implements SpineEventsPort {
  /** Append one fully-built event to the table's log. */
  protected abstract deliverEvent(tableId: string, event: EventEnvelope<unknown>): Promise<void>;

  /** Open ONE connection attempt to the table's stream; the reconnecting is done here. */
  protected abstract openStream(tableId: string, lastEventId: number, handlers: SpineStreamHandlers): OpenSpineStream;

  async announceCardPlayed(seat: TableSeat, gameCard: GameCard, faceDown: boolean): Promise<void> {
    const instanceId = requireCardInstanceId(gameCard);
    const event = faceDown
      ? buildCardPlayedFaceDownEvent(gameCard, instanceId, initiatorFor(seat), seat.seatId, seat.tableId)
      : buildCardPlayedEvent(gameCard, instanceId, initiatorFor(seat), seat.seatId, seat.tableId);
    await this.deliverEvent(seat.tableId, event);
  }

  async announceCardReturned(seat: TableSeat, gameCard: GameCard): Promise<void> {
    const instanceId = requireCardInstanceId(gameCard);
    await this.deliverEvent(seat.tableId, buildCardReturnedEvent(gameCard, instanceId, initiatorFor(seat), seat.seatId, seat.tableId));
  }

  async announceCardDiscarded(seat: TableSeat, gameCard: GameCard): Promise<void> {
    const instanceId = requireCardInstanceId(gameCard);
    await this.deliverEvent(seat.tableId, buildCardDiscardedEvent(gameCard, instanceId, initiatorFor(seat), seat.seatId, seat.tableId));
  }

  /**
   * Reconnect orchestration over `openStream`, which models only one connection attempt
   * (open, yield frames, end/drop).
   *
   * Every connect attempt sends the highest `seq` the listener has applied. The Spine
   * (`services/spine/lib/sse_stream.rb`) replays every stored event after it, then continues
   * into live delivery. The replayed events are held until the last of them is in, then handed
   * to `listener.catchUp` together; a connection that breaks before then has delivered nothing,
   * and the next one asks for the same events.
   *
   * An event the listener couldn't apply, live or missed, costs the connection too. The next one
   * brings it back with everything after it, so the cursor never passes it by.
   */
  followTable(tableId: string, listener: TableEventListener, appliedThrough: number): TableEventStream {
    let stopped = false;
    let closeCurrent: (() => void) | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let reconnectDelayMs = RECONNECT_DELAY_MS;
    let lastAppliedSeq = appliedThrough;
    // One chain for the whole subscription: deliveries stay in order, and a new connection's
    // never overlap work left over from the one before.
    let processingChain: Promise<void> = Promise.resolve();

    const connectOnce = (): void => {
      let held: unknown[] | undefined = [];
      // Set when something from this connection couldn't be applied: its later events must not be
      // applied either, or the cursor would move past what failed.
      let abandoned = false;
      let ended = false;
      let stream: OpenSpineStream | null = null;

      const connectionState = () => ({
        "spine.table_id": tableId,
        "spine.last_applied_seq": lastAppliedSeq,
        "spine.caught_up": held === undefined,
        "spine.held_count": held?.length ?? 0,
      });

      const scheduleReconnect = (): void => {
        reconnectTimer = setTimeout(() => {
          reconnectDelayMs = Math.min(reconnectDelayMs * 2, MAX_RECONNECT_DELAY_MS);
          connectOnce();
        }, reconnectDelayMs);
      };

      const isNews = (event: unknown): boolean => {
        const seq = extractSeq(event);
        if (seq === undefined || seq > lastAppliedSeq) return true;
        log.warn("spine sse: replayed an event at or before our cursor, skipping", {
          "spine.table_id": tableId,
          "spine.seq": seq,
          "spine.last_applied_seq": lastAppliedSeq,
        });
        return false;
      };

      const advancePast = (events: unknown[]): void => {
        for (const event of events) lastAppliedSeq = Math.max(lastAppliedSeq, extractSeq(event) ?? 0);
      };

      const deliver = async (events: unknown[], toListener: () => ReturnType<TableEventListener["applyEvent"]>): Promise<boolean> => {
        try {
          const { applied } = await toListener();
          if (applied) advancePast(events);
          return applied;
        } catch (error) {
          log.warn("spine sse: event handler threw", { "spine.table_id": tableId }, error);
          return false;
        }
      };

      const abandon = (failed: Record<string, string | number | undefined>): void => {
        abandoned = true;
        if (stopped || ended) return;
        log.warn("spine sse: could not apply an event, reconnecting", { ...connectionState(), ...failed, "spine.reconnect_delay_ms": reconnectDelayMs });
        stream?.close();
        scheduleReconnect();
      };

      const catchUp = async (replayed: unknown[]): Promise<void> => {
        if (stopped) return;
        const events = replayed.filter(isNews);
        const missed = { events, appliedThrough: lastAppliedSeq, sinceTheTableBegan: lastAppliedSeq === 0 };
        if (events.length === 0 || (await deliver(events, () => listener.catchUp(missed)))) {
          reconnectDelayMs = RECONNECT_DELAY_MS;
          return;
        }
        abandon({ "spine.failed_delivery": "catch-up" });
      };

      const applyLive = async (event: unknown): Promise<void> => {
        if (stopped || abandoned || !isNews(event)) return;
        if (await deliver([event], () => listener.applyEvent(event))) return;
        abandon({ "spine.failed_delivery": "live", "spine.seq": extractSeq(event) });
      };

      stream = this.openStream(tableId, lastAppliedSeq, {
        onFrame: ({ event }: SpineFrame): void => {
          if (held) held.push(event);
          else processingChain = processingChain.then(() => applyLive(event));
        },
        onCaughtUp: (): void => {
          const replayed = held ?? [];
          held = undefined;
          processingChain = processingChain.then(() => catchUp(replayed));
        },
        onEnd: (): void => {
          ended = true;
          if (stopped || abandoned) return;
          log.warn("spine sse: stream ended, reconnecting", connectionState());
          scheduleReconnect();
        },
        onDrop: (error: Error): void => {
          ended = true;
          if (stopped || abandoned) return;
          log.warn("spine sse: connection error, reconnecting", connectionState(), error);
          scheduleReconnect();
        },
      });
      closeCurrent = (): void => {
        if (held?.length) log.info("spine sse: stopped before catching up", connectionState());
        stream?.close();
      };
    };

    connectOnce();

    return {
      stop(): void {
        stopped = true;
        if (reconnectTimer) clearTimeout(reconnectTimer);
        closeCurrent?.();
      },
    };
  }
}

function initiatorFor(seat: TableSeat) {
  return { seatId: seat.seatId, playerName: seat.playerName, sessionId: seat.sessionId };
}

function requireCardInstanceId(gameCard: GameCard): string {
  if (!gameCard.cardInstanceId) {
    throw new Error(`${gameCard.card.name} has no cardInstanceId; cannot announce it to the Spine`);
  }
  return gameCard.cardInstanceId;
}
