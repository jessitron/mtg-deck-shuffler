import { GameCard } from "../domain-types.js";
import { MissedEvents } from "../port-spine/events/types.js";
import { Envelope, validateIncomingEvent } from "../port-spine/events/incomingEventValidation.js";
import {
  CARD_DISCARDED_EVENT_NAME,
  CARD_PLAYED_EVENT_NAME,
  CARD_PLAYED_FACE_DOWN_EVENT_NAME,
  CARD_RETURNED_EVENT_NAME,
} from "../port-tabletop/types.js";

const SEAT_JOINED_EVENT_NAME = "seat.joined";

export interface CardReturnedPayload {
  card: { cardDefinitionId: string; cardSource?: string; instanceId?: string };
  gameCardIndex: number;
  seat: string;
  fromZone?: string;
}

/**
 * Where a missed return stands, once everything after it is known.
 *
 * - `outstanding`: the card left the table and the Shuffler doesn't know. The only one to apply.
 * - `played-again`: the card went back to the table afterward.
 * - `already-home`: the player took it back from the Shuffler, or the Shuffler already has it.
 * - `superseded`: a later return of the same card says the same thing.
 * - `another-game`: it names a card of a different game that sat in this seat.
 * - `never-arrived`: no card of this game had reached the table. Restarting a game keeps its
 *   seat, so this is how the previous game's returns look when they name only a decklist index.
 */
export type ReturnVerdict = "outstanding" | "played-again" | "already-home" | "superseded" | "another-game" | "never-arrived";

export interface MissedReturn {
  event: Envelope<CardReturnedPayload>;
  verdict: ReturnVerdict;
  card?: GameCard;
}

interface CardAtTable {
  whereabouts: "on the table" | "home" | "never seen";
  latestReturn?: MissedReturn;
}

/** Judges every return from the table to this seat among the events the Shuffler missed, in table order. */
export function judgeMissedReturns(
  missed: MissedEvents,
  seatId: string | undefined,
  cards: readonly GameCard[]
): { returns: MissedReturn[]; invalidCount: number } {
  const returns: MissedReturn[] = [];
  let invalidCount = 0;

  const byInstanceId = new Map(cards.map((card) => [card.cardInstanceId, card]));
  const atTable = new Map<GameCard, CardAtTable>(
    cards.map((card) => [card, { whereabouts: missed.sinceTheTableBegan ? "never seen" : "on the table" }])
  );

  const settle = (instanceId: string, whereabouts: "on the table" | "home", verdict: ReturnVerdict): void => {
    const card = byInstanceId.get(instanceId);
    if (!card) return;
    const known = atTable.get(card)!;
    if (known.latestReturn) known.latestReturn.verdict = verdict;
    atTable.set(card, { whereabouts });
  };

  for (const event of missed.events) {
    const name = (event as { name?: unknown } | null)?.name;
    switch (name) {
      case SEAT_JOINED_EVENT_NAME:
        for (const instanceId of commanderInstanceIds(event)) settle(instanceId, "on the table", "played-again");
        break;

      case CARD_PLAYED_EVENT_NAME:
      case CARD_PLAYED_FACE_DOWN_EVENT_NAME:
      case CARD_DISCARDED_EVENT_NAME: {
        const instanceId = instanceIdIn(event);
        if (instanceId === undefined) invalidCount++;
        else settle(instanceId, "on the table", "played-again");
        break;
      }

      case CARD_RETURNED_EVENT_NAME: {
        const result = validateIncomingEvent<CardReturnedPayload>(event, CARD_RETURNED_EVENT_NAME);
        if (!result.ok) {
          invalidCount++;
          break;
        }
        const { payload, occurredIn } = result.envelope;
        if (occurredIn === "shuffler") {
          if (payload.card.instanceId) settle(payload.card.instanceId, "home", "already-home");
          break;
        }
        if (payload.seat !== seatId) break;
        returns.push(judge(result.envelope));
        break;
      }
    }
  }

  for (const missedReturn of returns) {
    if (missedReturn.verdict === "outstanding" && !isAway(missedReturn.card!)) missedReturn.verdict = "already-home";
  }
  return { returns, invalidCount };

  function judge(event: Envelope<CardReturnedPayload>): MissedReturn {
    const { card: named, gameCardIndex } = event.payload;
    const card = named.instanceId ? byInstanceId.get(named.instanceId) : cards[gameCardIndex];
    if (!card) return { event, verdict: named.instanceId ? "another-game" : "never-arrived" };

    const known = atTable.get(card)!;
    if (known.whereabouts === "never seen") return { event, card, verdict: "never-arrived" };
    if (known.whereabouts === "home") return { event, card, verdict: "already-home" };

    if (known.latestReturn) known.latestReturn.verdict = "superseded";
    const missedReturn: MissedReturn = { event, card, verdict: "outstanding" };
    known.latestReturn = missedReturn;
    return missedReturn;
  }
}

/** A commander waits in the Shuffler's command zone while its card is out on the tabletop. */
function isAway(card: GameCard): boolean {
  return card.location.type === "Table" || card.location.type === "CommandZone";
}

function instanceIdIn(event: unknown): string | undefined {
  const instanceId = (event as { payload?: { card?: { instanceId?: unknown } } }).payload?.card?.instanceId;
  return typeof instanceId === "string" ? instanceId : undefined;
}

function commanderInstanceIds(event: unknown): string[] {
  const commanders = (event as { payload?: { commanders?: unknown } }).payload?.commanders;
  if (!Array.isArray(commanders)) return [];
  return commanders.map((commander) => instanceIdIn({ payload: commander })).filter((id) => id !== undefined);
}
