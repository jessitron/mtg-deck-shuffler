import { cardSourceOf, type CardSource } from "../../shared/cardSource.js";
import { slugifyTableName } from "../../shared/slugify.js";
import type { ArrivingCard } from "../../shared/sharedTabletop/table.js";
import { validateIncomingEvent, type Envelope } from "../contractValidation.js";
import { darkerColor } from "../tableFurniture.js";
import { SHARED_TABLETOP_ORIGIN } from "./spineEnvelope.js";
import type { Arrival, SharedTabletop } from "./tableServer.js";

/** What the shared tabletop made of an event. */
export type Heard =
  | { readonly outcome: Arrival | "seated" | "already seated" | "taken back" | "not here" | "echo" | "repeated" | "not used" }
  | { readonly outcome: "invalid"; readonly why: string };

/** Turns the Spine's events into what happens on one shared tabletop, each of them once. */
export interface SpineFeed {
  /** `seatIndex` is the seat's place at the table, by join order. */
  seatJoined(event: unknown, seatIndex: number): Heard;
  /** Any other event. */
  hear(event: unknown): Heard;
}

interface CardOnTheWire {
  card: { cardDefinitionId: string; cardSource?: CardSource; instanceId: string };
  cardName: string;
  frontImageUrl: string;
  backImageUrl: string | null;
}

interface CardArrived extends CardOnTheWire {
  face: "front" | "back";
  owner: string;
  isCommander: boolean;
  gameCardIndex?: number;
}

interface CardReturned {
  card: { instanceId?: string };
  gameCardIndex: number;
  seat: string;
}

interface SeatJoined {
  deckName: string;
  playmatImageUrl?: string;
  cardBackImageUrl?: string;
  sleeveColor?: string;
  primaryColor?: string;
  secondaryColor?: string;
  commanders?: CardOnTheWire[];
}

const picture = ({ card, cardName, frontImageUrl, backImageUrl }: CardOnTheWire) => ({
  instanceId: card.instanceId,
  cardDefinitionId: card.cardDefinitionId,
  cardSource: cardSourceOf(card),
  cardName,
  frontImageUrl,
  backImageUrl,
});

const arriving = (payload: CardArrived, faceDown: boolean): ArrivingCard => ({
  ...picture(payload),
  owner: payload.owner,
  isCommander: payload.isCommander,
  gameCardIndex: payload.gameCardIndex ?? null,
  face: payload.face,
  faceDown,
});

const commander = (payload: CardOnTheWire, owner: string): ArrivingCard => ({ ...picture(payload), owner, isCommander: true, gameCardIndex: null, face: "front", faceDown: false });

const nameOf = (event: unknown) => (typeof event === "object" && event !== null && "name" in event ? event.name : undefined);

export function startSpineFeed(slug: string, table: SharedTabletop): SpineFeed {
  /** Events that have done what they do. */
  const done = new Set<string>();

  function read<Payload>(event: unknown, name: string, use: (envelope: Envelope<Payload>) => Heard): Heard {
    const read = validateIncomingEvent<Payload>(event, name);
    if (!read.ok) return { outcome: "invalid", why: read.error };
    const { envelope } = read;
    if (slugifyTableName(envelope.tableId) !== slug) return { outcome: "invalid", why: "the event is for another table" };
    if (done.has(envelope.id)) return { outcome: "repeated" };
    const heard = use(envelope);
    if (heard.outcome !== "no seat" && heard.outcome !== "invalid") done.add(envelope.id);
    return heard;
  }

  const arrives = (event: unknown, name: string, onto: "stack" | "graveyard", faceDown = false) =>
    read<CardArrived>(event, name, ({ payload }) => ({ outcome: table.cardArrives(arriving(payload, faceDown), onto) }));

  /** tldraw's page doesn't name the card's instance, so its owner and index have to do. */
  const returnedCard = ({ card, seat, gameCardIndex }: CardReturned) =>
    card.instanceId ?? [...table.table().cards.values(), ...table.table().departing.values()].find((c) => c.owner === seat && c.gameCardIndex === gameCardIndex)?.instanceId;

  return {
    seatJoined: (event, seatIndex) =>
      read<SeatJoined>(event, "seat.joined", ({ initiator: { seatId, playerName }, payload }) => {
        if (!seatId) return { outcome: "invalid", why: "seat.joined names no seat" };
        const { deckName, playmatImageUrl, cardBackImageUrl, sleeveColor, primaryColor, secondaryColor, commanders = [] } = payload;
        const seat = { seatId, seatIndex, playerName, deckName, playmatImageUrl, cardBackImageUrl, sleeveColor, titleColor: darkerColor(primaryColor, secondaryColor) };
        const joined = table.seatJoins(
          seat,
          commanders.map((c) => commander(c, seatId))
        );
        return { outcome: joined ? "seated" : "already seated" };
      }),
    hear(event) {
      switch (nameOf(event)) {
        case "card.played":
          return arrives(event, "card.played", "stack");
        case "card.played-face-down":
          return arrives(event, "card.played-face-down", "stack", true);
        case "card.discarded":
          return arrives(event, "card.discarded", "graveyard");
        case "card.returned":
          return read<CardReturned>(event, "card.returned", ({ origin, payload }) => {
            if (origin === SHARED_TABLETOP_ORIGIN) return { outcome: "echo" };
            const card = returnedCard(payload);
            return { outcome: card !== undefined && table.cardTakenBack(card) ? "taken back" : "not here" };
          });
        default:
          return { outcome: "not used" };
      }
    },
  };
}
