import type { CardSource } from "../cardSource.js";

/** The table the shared tabletop keeps, and what happens on it. Server and client apply the same actions the same way. */

export interface Point {
  readonly x: number;
  readonly y: number;
}

export type ZoneKind = "stack" | "playmat" | "library" | "graveyard" | "exile" | "command";

export interface ZoneName {
  readonly kind: ZoneKind;
  /** Whose zone it is; null for the Stack, which is everyone's. */
  readonly seatId: string | null;
}

export interface Zone extends ZoneName {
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
  /** Two colors for the deck: the sleeve's when it has one, and one from its playmat. Null when the Shuffler didn't say. */
  readonly primaryColor: string | null;
  readonly secondaryColor: string | null;
  readonly titleArea: { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
}

/** A printed side of a card. */
export type Face = "front" | "back";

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
  readonly face: Face;
  readonly faceDown: boolean;
}

export interface Card extends ArrivingCard {
  /** 1 the first time this card came to the table. Actions name it, so a late one can't touch the card's next arrival. */
  readonly arrival: number;
  /** The card's centre. */
  readonly at: Point;
  /** The zone it was put in, whatever it lies over: a card held by its corner can hang outside. Null on bare table. */
  readonly zone: ZoneName | null;
  readonly tapped: boolean;
}

export interface Table {
  readonly seats: readonly Seat[];
  /** The last one lies on top. */
  readonly cards: ReadonlyMap<string, Card>;
  /** On their way into their owners' libraries, until the Spine has heard. `at` is where they were let go. No player can act on one. */
  readonly departing: ReadonlyMap<string, Card>;
  readonly zones: readonly Zone[];
  /** Something that happened here has waited a while for the Spine to hear it. */
  readonly spineIsBehind: boolean;
}

/** One arrival of one card. */
export interface CardOnce {
  readonly card: string;
  readonly arrival: number;
}

/** Where a card is let go. */
export interface Landing {
  /** Where its centre lands. */
  readonly to: Point;
  /** Where the player points. This decides the zone. */
  readonly pointer: Point;
}

/** What a player does. */
export type PlayerAction =
  | ({ readonly kind: "move card" } & Landing & CardOnce)
  /** `to` is where its centre was when the player let go. */
  | ({ readonly kind: "return card"; readonly to: Point } & CardOnce)
  /** Says how the card should end up, so two players who click at once don't undo each other. */
  | ({ readonly kind: "tap card"; readonly tapped: boolean } & CardOnce)
  | ({ readonly kind: "bring card to front" } & CardOnce)
  /** Says which printed side should be up. */
  | ({ readonly kind: "transform card"; readonly face: Face } & CardOnce)
  | ({ readonly kind: "turn card over"; readonly faceDown: boolean } & CardOnce);

/** What the server does: on the Spine's word, or for the lack of it. */
export type ServerAction =
  | { readonly kind: "seat joins"; readonly seat: Seat; readonly zones: readonly Zone[] }
  | { readonly kind: "card arrives"; readonly card: Card }
  | ({ readonly kind: "card taken back" } & CardOnce)
  /** The Spine has heard: the card is in its library. */
  | ({ readonly kind: "return heard" } & CardOnce)
  /** The Spine refused to have the card back, so it's on the table again. */
  | { readonly kind: "return failed"; readonly card: Card }
  | { readonly kind: "spine is behind"; readonly behind: boolean };

export type Action = PlayerAction | ServerAction;

export const EMPTY_TABLE: Table = { seats: [], cards: new Map(), departing: new Map(), zones: [], spineIsBehind: false };

export function cardNamed(table: Table, { card, arrival }: CardOnce): Card | undefined {
  const found = table.cards.get(card);
  return found?.arrival === arrival ? found : undefined;
}

/** The card, if that arrival of it is on its way into its library. */
export function departingCard(table: Table, { card, arrival }: CardOnce): Card | undefined {
  const found = table.departing.get(card);
  return found?.arrival === arrival ? found : undefined;
}

/** The zone a card let go here is in. Off the Stack is for good; within it, a nudge. */
export function zoneFor(table: Table, card: Card, point: Point): ZoneName | null {
  if (card.zone?.kind === "stack" && isOverTheStack(table, point)) return card.zone;
  const zone = zoneAt(table, point);
  return zone && { kind: zone.kind, seatId: zone.seatId };
}

const isDiscardZone = (zone: ZoneName | null) => zone?.kind === "graveyard" || zone?.kind === "exile";

/** A card comes into a graveyard or exile upright. A nudge within one leaves it as it is. */
export function landed(table: Table, card: Card, { to, pointer }: Landing): Card {
  const zone = zoneFor(table, card, pointer);
  return { ...card, at: to, zone, tapped: card.tapped && !(isDiscardZone(zone) && !sameZone(card.zone, zone)) };
}

function withOnTop(table: Table, card: Card): Table {
  const cards = new Map(table.cards);
  cards.delete(card.instanceId);
  return { ...table, cards: cards.set(card.instanceId, card) };
}

/** The card changed where it lies: setting a key that's there keeps its place in the order. */
const withInPlace = (table: Table, card: Card): Table => ({ ...table, cards: new Map(table.cards).set(card.instanceId, card) });

function without(cards: ReadonlyMap<string, Card>, card: string): ReadonlyMap<string, Card> {
  const rest = new Map(cards);
  return rest.delete(card) ? rest : cards;
}

/** The table after the action. An action on a card that has left changes nothing. */
export function apply(table: Table, action: Action): Table {
  switch (action.kind) {
    case "seat joins":
      return { ...table, seats: [...table.seats, action.seat], zones: [...table.zones, ...action.zones] };
    case "card arrives":
    case "return failed":
      return { ...withOnTop(table, action.card), departing: without(table.departing, action.card.instanceId) };
    case "move card": {
      const card = cardNamed(table, action);
      return card ? withOnTop(table, landed(table, card, action)) : table;
    }
    case "tap card": {
      const card = cardNamed(table, action);
      return card ? withInPlace(table, { ...card, tapped: action.tapped }) : table;
    }
    case "transform card": {
      const card = cardNamed(table, action);
      return card && canTransform(card) ? withInPlace(table, { ...card, face: action.face }) : table;
    }
    case "turn card over": {
      const card = cardNamed(table, action);
      return card ? withInPlace(table, { ...card, faceDown: action.faceDown }) : table;
    }
    case "bring card to front": {
      const card = cardNamed(table, action);
      return card ? withOnTop(table, card) : table;
    }
    case "return card": {
      const card = cardNamed(table, action);
      return card ? { ...table, cards: without(table.cards, action.card), departing: new Map(table.departing).set(action.card, { ...card, at: action.to }) } : table;
    }
    case "return heard":
      return departingCard(table, action) ? { ...table, departing: without(table.departing, action.card) } : table;
    case "card taken back": {
      if (!cardNamed(table, action) && !departingCard(table, action)) return table;
      return { ...table, cards: without(table.cards, action.card), departing: without(table.departing, action.card) };
    }
    case "spine is behind":
      return { ...table, spineIsBehind: action.behind };
  }
}

export const contains = (zone: Zone, { x, y }: Point) => x >= zone.x && x <= zone.x + zone.w && y >= zone.y && y <= zone.y + zone.h;

export const isOverTheStack = (table: Table, point: Point): boolean => table.zones.some((z) => z.kind === "stack" && contains(z, point));

/** The zone a card from elsewhere lands in here: never the Stack, which only a played card is on. Null on bare table. Zones never overlap (`cardLayout.ts` checks). */
export const zoneAt = (table: Table, point: Point): Zone | null => table.zones.find((z) => z.kind !== "stack" && contains(z, point)) ?? null;

export const canGoBack = (card: Card) => card.gameCardIndex !== null;

export const hasPrintedBack = (card: Card) => card.backImageUrl !== null;

/** Face down, it has no sides to choose from until it's turned up. */
export const canTransform = (card: Card) => hasPrintedBack(card) && !card.faceDown;

export interface DroppedCard {
  readonly card: Card;
  /** Where its centre lands. */
  readonly to: Point;
}

/**
 * What a player means by letting go of these cards with the pointer here. The pointer decides,
 * not where the cards land: over a library that takes every one of them, they go back; anywhere
 * else, each one moves, into the zone the pointer is in.
 */
export function whatADropMeans(table: Table, dropped: readonly DroppedCard[], pointer: Point): PlayerAction[] {
  const zone = zoneAt(table, pointer);
  const goesBack = zone?.kind === "library" && dropped.every(({ card }) => card.owner === zone.seatId && canGoBack(card));
  return dropped.map(({ card, to }) => {
    const once = { card: card.instanceId, arrival: card.arrival };
    return goesBack ? { kind: "return card", ...once, to } : { kind: "move card", ...once, to, pointer };
  });
}

/** What a player means by clicking this card, as they see it. Its zone decides, wherever its middle lies. */
export function whatAClickMeans({ instanceId, arrival, zone, tapped }: Card): PlayerAction {
  const once = { card: instanceId, arrival };
  return isDiscardZone(zone) ? { kind: "bring card to front", ...once } : { kind: "tap card", ...once, tapped: !tapped };
}

/** Why the table would be the same after this, or undefined if it wouldn't. A move always counts. */
export function whyNothingChanges(table: Table, action: PlayerAction): string | undefined {
  const card = cardNamed(table, action);
  if (!card) return undefined;
  const already = (so: boolean, how: string) => (so ? `that card is ${how} already` : undefined);
  switch (action.kind) {
    case "tap card":
      return already(card.tapped === action.tapped, action.tapped ? "tapped" : "untapped");
    case "transform card":
      if (!hasPrintedBack(card)) return "that card has no printed back";
      if (card.faceDown) return "that card is face down";
      return already(card.face === action.face, `${action.face} up`);
    case "turn card over":
      return already(card.faceDown === action.faceDown, action.faceDown ? "face down" : "face up");
    case "bring card to front":
      return already([...table.cards.keys()].at(-1) === action.card, "in front");
    case "move card":
    case "return card":
      return undefined;
  }
}

/** The battlefield is every playmat, and all the table no other zone claims, over the Stack included. */
const isBattlefield = (zone: ZoneName | null) => zone === null || zone.kind === "playmat";

export const sameZone = (a: ZoneName | null, b: ZoneName | null) => a?.kind === b?.kind && a?.seatId === b?.seatId;

/** Whether a move between these zones likely means something in the game. Off the edge of a playmat is still the battlefield. */
export function changesZone(from: ZoneName | null, to: ZoneName | null): boolean {
  if ((from === null || to === null) && isBattlefield(from) && isBattlefield(to)) return false;
  return !sameZone(from, to);
}
