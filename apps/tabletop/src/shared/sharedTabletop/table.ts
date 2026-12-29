import type { CardSource } from "../cardSource.js";

/** The table the shared tabletop keeps, and what happens on it. Server and client apply the same actions the same way. */

export interface Point {
  readonly x: number;
  readonly y: number;
}

export type ZoneKind = "stack" | "playmat" | "library" | "graveyard" | "exile" | "command";

export interface Zone {
  readonly kind: ZoneKind;
  /** Whose zone it is; null for the Stack, which is everyone's. */
  readonly seatId: string | null;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** A player's place, and how their things look. */
export interface Seat {
  readonly seatId: string;
  readonly playerName: string;
  readonly deckName: string | null;
  readonly playmatImageUrl: string | null;
  /** Null when the seat has a sleeve, which covers every back. */
  readonly cardBackImageUrl: string | null;
  readonly sleeveColor: string | null;
  readonly titleColor: string;
  readonly titleArea: { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
}

/** A card as it comes to the table. */
export interface ArrivingCard {
  readonly instanceId: string;
  readonly cardDefinitionId: string;
  readonly cardSource: CardSource;
  readonly owner: string;
  /** Null when the Shuffler didn't say, as for a commander: such a card can't go back to its library. */
  readonly gameCardIndex: number | null;
  readonly isCommander: boolean;
  readonly cardName: string;
  readonly frontImageUrl: string;
  /** Null when the card has no printed back. */
  readonly backImageUrl: string | null;
  /** Which printed side is up. A face-down card keeps it. */
  readonly face: "front" | "back";
  readonly faceDown: boolean;
}

export interface Card extends ArrivingCard {
  /** 1 the first time this card came to the table. Actions name it, so a late one can't touch the card's next arrival. */
  readonly arrival: number;
  /** The card's centre. */
  readonly at: Point;
  /** It was played and hasn't left the Stack since. Lying over the Stack isn't enough: players fight there. */
  readonly onTheStack: boolean;
}

export interface Table {
  readonly seats: readonly Seat[];
  /** The last one lies on top. */
  readonly cards: ReadonlyMap<string, Card>;
  readonly zones: readonly Zone[];
}

/** One arrival of one card. */
export interface CardOnce {
  readonly card: string;
  readonly arrival: number;
}

/** What a player does. */
export type PlayerAction = ({ readonly kind: "move card"; readonly to: Point } & CardOnce) | ({ readonly kind: "return card" } & CardOnce);

/** What the server does: on the Spine's word, or to put back a card the Spine refused to return. */
export type ServerAction =
  | { readonly kind: "seat joins"; readonly seat: Seat; readonly zones: readonly Zone[] }
  | { readonly kind: "card arrives"; readonly card: Card }
  | ({ readonly kind: "card taken back" } & CardOnce)
  | { readonly kind: "return failed"; readonly card: Card };

export type Action = PlayerAction | ServerAction;

export const EMPTY_TABLE: Table = { seats: [], cards: new Map(), zones: [] };

export function cardNamed(table: Table, { card, arrival }: CardOnce): Card | undefined {
  const found = table.cards.get(card);
  return found?.arrival === arrival ? found : undefined;
}

/** The card once it lands here. Off the Stack is for good; within it, a nudge. */
export const landed = (table: Table, card: Card, to: Point): Card => ({ ...card, at: to, onTheStack: card.onTheStack && isOverTheStack(table, to) });

function withOnTop(table: Table, card: Card): Table {
  const cards = new Map(table.cards);
  cards.delete(card.instanceId);
  return { ...table, cards: cards.set(card.instanceId, card) };
}

/** The table after the action. An action on a card that has left changes nothing. */
export function apply(table: Table, action: Action): Table {
  switch (action.kind) {
    case "seat joins":
      return { ...table, seats: [...table.seats, action.seat], zones: [...table.zones, ...action.zones] };
    case "card arrives":
    case "return failed":
      return withOnTop(table, action.card);
    case "move card": {
      const card = cardNamed(table, action);
      return card ? withOnTop(table, landed(table, card, action.to)) : table;
    }
    case "return card":
    case "card taken back": {
      if (!cardNamed(table, action)) return table;
      const cards = new Map(table.cards);
      cards.delete(action.card);
      return { ...table, cards };
    }
  }
}

export const contains = (zone: Zone, { x, y }: Point) => x >= zone.x && x <= zone.x + zone.w && y >= zone.y && y <= zone.y + zone.h;

const theStack = (table: Table) => table.zones.find((z) => z.kind === "stack");

export function isOverTheStack(table: Table, point: Point): boolean {
  const stack = theStack(table);
  return stack !== undefined && contains(stack, point);
}

/** The zone a card dropped here lands in: never the Stack, which only a played card is on. Null on bare table. Zones never overlap (`cardLayout.ts` checks). */
export const zoneAt = (table: Table, point: Point): Zone | null => table.zones.find((z) => z.kind !== "stack" && contains(z, point)) ?? null;

export const zoneOf = (table: Table, card: Card): Zone | null => (card.onTheStack && theStack(table)) || zoneAt(table, card.at);

export const canGoBack = (card: Card) => card.gameCardIndex !== null;

export interface DroppedCard {
  readonly card: Card;
  /** Where its centre lands. */
  readonly to: Point;
}

/**
 * What a player means by letting go of these cards with the pointer here. The pointer decides,
 * not where the cards land: over a library that takes every one of them, they go back; anywhere
 * else, each one moves.
 */
export function whatADropMeans(table: Table, dropped: readonly DroppedCard[], pointer: Point): PlayerAction[] {
  const zone = zoneAt(table, pointer);
  const goesBack = zone?.kind === "library" && dropped.every(({ card }) => card.owner === zone.seatId && canGoBack(card));
  return dropped.map(({ card, to }) => {
    const once = { card: card.instanceId, arrival: card.arrival };
    return goesBack ? { kind: "return card", ...once } : { kind: "move card", ...once, to };
  });
}

/** The battlefield is every playmat, and all the table no other zone claims, over the Stack included. */
const isBattlefield = (zone: Zone | null) => zone === null || zone.kind === "playmat";

/** Whether a move between these spots likely means something in the game. Off the edge of a playmat is still the battlefield. */
export function changesZone(from: Zone | null, to: Zone | null): boolean {
  if ((from === null || to === null) && isBattlefield(from) && isBattlefield(to)) return false;
  return from?.kind !== to?.kind || from?.seatId !== to?.seatId;
}
