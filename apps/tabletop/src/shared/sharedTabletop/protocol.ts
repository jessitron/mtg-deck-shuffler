import { cardNamed, type Action, type Card, type CardOnce, type PlayerAction, type Point, type Seat, type Table, type Zone } from "./table.js";

/**
 * What a tab and the table server say to each other. The server numbers what happens (`seq`), so a
 * tab can tell it missed something; a tab numbers its own actions (`n`), so the server applies each
 * once however often it's sent. Every connection starts with the whole table, which is the one way
 * to recover from anything.
 */
export const PROTOCOL_VERSION = 8;

/** The server closes with this to say: this page is out of date, reload it. */
export const RELOAD_CLOSE_CODE = 4001;

/** A client that hears nothing is cut off after this long, so it pings. */
export const PING_EVERY_MS = 5_000;

/** A gap a tab saw in the server's numbers. */
export interface Missed {
  readonly expected: number;
  readonly got: number;
  /** It had already reconnected for a gap, and that didn't fix it. */
  readonly retried: boolean;
  readonly noticedBy: "happened" | "pong";
}

export interface Hello {
  readonly type: "hello";
  readonly protocol: number;
  /** One page load. */
  readonly client: string;
  /** Counts this client's connections, so a late older one can't take over. */
  readonly dial: number;
  readonly seatId?: string;
  readonly visitorName?: string;
  /** Why it reconnected, if a gap. Sent until a welcome arrives. */
  readonly missed?: Missed;
  readonly traceparent?: string;
}

export interface Act {
  readonly type: "act";
  readonly n: number;
  readonly action: PlayerAction;
  readonly traceparent?: string;
}

/** A card in a player's hand, mid-drag. The table doesn't change until they drop it, and no other player can act on it. Losing the connection empties the hand. */
export interface Holding extends CardOnce {
  /** Where the card lay when they picked it up. Once it moves, whoever moved it, nobody holds it. */
  readonly from: Point;
  /** From the pointer to the card's centre. */
  readonly grab: Point;
}

/** A player's pointer, and the card it holds. Each message says all of it, so a lost one costs nothing. */
export interface Pointing {
  readonly at: Point;
  readonly holding?: Holding;
}

/** Where a held card's centre is, or would land. */
export const centreOf = (pointer: Point, { grab }: Pick<Holding, "grab">): Point => ({ x: pointer.x + grab.x, y: pointer.y + grab.y });

/** The card, if this hold still has it. */
export function heldCard(table: Table, holding: Omit<Holding, "grab">): Card | undefined {
  const card = cardNamed(table, holding);
  return card?.at.x === holding.from.x && card.at.y === holding.from.y ? card : undefined;
}

/** Which of these hands has the card. */
export const handWith = <Hand extends Pointing>(table: Table, hands: readonly Hand[], cardId: string): Hand | undefined => hands.find(({ holding }) => holding?.card === cardId && heldCard(table, holding) !== undefined);

export type ClientMessage =
  | Hello
  | Act
  | ({ readonly type: "cursor" } & Pointing)
  /** It reconnected once for a gap, sees another, and plays on. */
  | { readonly type: "missed"; readonly missed: Missed }
  | { readonly type: "ping" };

export interface Cursor extends Pointing {
  readonly session: string;
  readonly name: string;
}

export type ServerMessage =
  | {
      readonly type: "welcome";
      readonly seq: number;
      readonly table: TableOnTheWire;
      /** The last of this client's actions the server has dealt with. The client numbers its next one from here: a restarted server says 0. */
      readonly yourLast: number;
      readonly cursors: readonly Cursor[];
    }
  /** Everyone hears this, the player who acted included: `by` is how they know it's theirs. */
  | { readonly type: "happened"; readonly seq: number; readonly action: Action; readonly by?: { readonly client: string; readonly n: number } }
  | { readonly type: "refused"; readonly n: number; readonly reason: string }
  | ({ readonly type: "cursor" } & Cursor)
  | { readonly type: "gone"; readonly session: string }
  | { readonly type: "pong"; readonly seq: number };

export interface TableOnTheWire {
  readonly seats: readonly Seat[];
  readonly cards: readonly Card[];
  readonly departing: readonly Card[];
  readonly zones: readonly Zone[];
  readonly spineIsBehind: boolean;
}

const byInstance = (cards: readonly Card[]): ReadonlyMap<string, Card> => new Map(cards.map((c) => [c.instanceId, c]));

export const toWire = (table: Table): TableOnTheWire => ({ ...table, cards: [...table.cards.values()], departing: [...table.departing.values()] });
export const fromWire = (wire: TableOnTheWire): Table => ({ ...wire, cards: byInstance(wire.cards), departing: byInstance(wire.departing) });

/** `out of date`: a hello in another version, of which only the gap report is read. */
export type ParsedMessage = ClientMessage | { readonly type: "out of date"; readonly missed?: Missed } | { readonly type: "malformed" };

const MALFORMED = { type: "malformed" } as const;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
export const isName = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 200;
const optionalName = (v: unknown): string | undefined => (isName(v) ? v : undefined);

function pointIn(v: unknown): Point | undefined {
  return isRecord(v) && Number.isFinite(v.x) && Number.isFinite(v.y) ? { x: v.x as number, y: v.y as number } : undefined;
}

function missedIn(v: unknown): Missed | undefined {
  if (!isRecord(v) || !isCount(v.expected) || !isCount(v.got)) return undefined;
  return { expected: v.expected, got: v.got, retried: v.retried === true, noticedBy: v.noticedBy === "pong" ? "pong" : "happened" };
}

function holdingIn(v: unknown): Holding | undefined {
  if (!isRecord(v) || !isName(v.card) || !isCount(v.arrival)) return undefined;
  const [from, grab] = [pointIn(v.from), pointIn(v.grab)];
  return from && grab && { card: v.card, arrival: v.arrival, from, grab };
}

function actionIn(v: unknown): PlayerAction | undefined {
  if (!isRecord(v) || !isName(v.card) || !isCount(v.arrival)) return undefined;
  const once = { card: v.card, arrival: v.arrival };
  if (v.kind === "bring card to front") return { kind: "bring card to front", ...once };
  if (v.kind === "tap card") return typeof v.tapped === "boolean" ? { kind: "tap card", ...once, tapped: v.tapped } : undefined;
  if (v.kind === "transform card") return v.face === "front" || v.face === "back" ? { kind: "transform card", ...once, face: v.face } : undefined;
  if (v.kind === "turn card over") return typeof v.faceDown === "boolean" ? { kind: "turn card over", ...once, faceDown: v.faceDown } : undefined;
  const [to, pointer] = [pointIn(v.to), pointIn(v.pointer)];
  if (v.kind === "return card") return to && { kind: "return card", ...once, to };
  return v.kind === "move card" && to && pointer ? { kind: "move card", ...once, to, pointer } : undefined;
}

/** Reads what a client sent, trusting none of it. */
export function parseClientMessage(text: string): ParsedMessage {
  let m: unknown;
  try {
    m = JSON.parse(text);
  } catch {
    return MALFORMED;
  }
  if (!isRecord(m)) return MALFORMED;
  switch (m.type) {
    case "hello": {
      const missed = missedIn(m.missed);
      if (m.protocol !== PROTOCOL_VERSION) return { type: "out of date", missed };
      if (!isName(m.client) || !isCount(m.dial)) return MALFORMED;
      return { type: "hello", protocol: PROTOCOL_VERSION, client: m.client, dial: m.dial, seatId: optionalName(m.seatId), visitorName: optionalName(m.visitorName), missed, traceparent: optionalName(m.traceparent) };
    }
    case "act": {
      const action = actionIn(m.action);
      return isCount(m.n) && action ? { type: "act", n: m.n, action, traceparent: optionalName(m.traceparent) } : MALFORMED;
    }
    case "cursor": {
      const at = pointIn(m.at);
      const holding = holdingIn(m.holding);
      return at && (holding || m.holding === undefined) ? { type: "cursor", at, holding } : MALFORMED;
    }
    case "missed": {
      const missed = missedIn(m.missed);
      return missed ? { type: "missed", missed } : MALFORMED;
    }
    case "ping":
      return { type: "ping" };
    default:
      return MALFORMED;
  }
}
