import { randomUUID } from "node:crypto";
import { context, propagation, ROOT_CONTEXT, SpanKind, trace, type Attributes, type Span } from "@opentelemetry/api";
import {
  apply,
  canGoBack,
  cardNamed,
  departingCard,
  EMPTY_TABLE,
  hasPrintedBack,
  isOverTheStack,
  landed,
  sameZone,
  whyNothingChanges,
  zoneFor,
  type Action,
  type ArrivingCard,
  type Card,
  type CardOnce,
  type Seat,
  type PlayerAction,
  type Point,
  type Table,
  type Zone,
  type ZoneKind,
  type ZoneName,
} from "../../shared/sharedTabletop/table.js";
import { handWith, heldCard, parseClientMessage, RELOAD_CLOSE_CODE, toWire, type Act, type Hello, type Holding, type Missed, type Pointing, type ServerMessage } from "../../shared/sharedTabletop/protocol.js";
import { tableNameFromSlug } from "../../shared/slugify.js";
import {
  CARD_H,
  CARD_W,
  clearSpotsNear,
  commandZoneBounds,
  commandZoneCardPosition,
  exileBounds,
  GAP,
  graveyardBounds,
  graveyardCardPosition,
  libraryBounds,
  LIFE_COUNTER_W,
  NAME_LABEL_HEIGHT,
  nameLabelPosition,
  PLAYMAT_W,
  REFUSED_CARD_STEP,
  playmatBounds,
  stackBounds,
  stackCardPosition,
  type Bounds,
} from "../cardLayout.js";
import { validateIncomingEvent } from "../contractValidation.js";
import { log } from "../log.js";
import type { Reports } from "./reports.js";
import { spineEnvelope, type SeatedPlayer } from "./spineEnvelope.js";
import { startSpineOutbox, type SpineGateway } from "./spineOutbox.js";

/** What the table needs of a socket. A `ws` WebSocket is one. */
export interface SharedTabletopSocket {
  readonly readyState: number;
  send(text: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: "message" | "close" | "error", listener: (event: any) => void): void;
}

export interface SharedTabletopOptions {
  /** The table's slug, which is its id at the Spine. */
  slug: string;
  spine: SpineGateway;
  reports?: Reports;
  newId?: () => string;
  onSessionRemoved?(args: { sessionId: string; numSessionsRemaining: number }): void;
}

/** What a seat brings, as far as anyone said. */
export type JoiningSeat = SeatedPlayer & { seatIndex: number } & Partial<Omit<Seat, "titleArea">>;

export type Arrival = "landed" | "already here" | "no seat";

/** One table: it decides what happens, in what order, and tells every tab and the Spine. */
export interface SharedTabletop {
  /** Every connection is a session of its own. Returns its id. */
  connect(socket: SharedTabletopSocket): string;
  /** Its commanders start in its command zone. False, and nothing changes, if it's here already. */
  seatJoins(seat: JoiningSeat, commanders?: readonly ArrivingCard[]): boolean;
  /** A played card lands on the Stack, at the edge nearest its owner; a discarded one on its owner's graveyard. */
  cardArrives(card: ArrivingCard, onto?: "stack" | "graveyard"): Arrival;
  /** The Shuffler has it again. False if it isn't on the table, nor on its way off. */
  cardTakenBack(instanceId: string): boolean;
  table(): Table;
  activeSessionCount(): number;
  /** Events the Spine hasn't answered for. */
  untold(): number;
}

interface Session {
  readonly id: string;
  readonly socket: SharedTabletopSocket;
  hello?: Hello;
  cursor?: Pointing;
  /** When it picked up the card in its hand. */
  heldSince?: number;
  idle?: ReturnType<typeof setTimeout>;
}

/** What the table remembers of one page load, across its connections. */
interface Client {
  dial: number;
  session?: Session;
  /** The last of its actions the table dealt with. */
  last: number;
}

type Decision = { readonly outcome: "accepted"; readonly seq: number } | { readonly outcome: "refused" | "no change"; readonly reason: string };

const OPEN = 1;
/** A client pings more often than this. */
const SILENT_FOR_MS = 20_000;

const tracer = trace.getTracer("mtg-tabletop");

const zone = (kind: ZoneKind, seatId: string | null, { x, y, w, h }: Bounds): Zone => ({ kind, seatId, x, y, w, h });

/** The middle of a card whose corner is here. */
const middleOf = (corner: Point): Point => ({ x: corner.x + CARD_W / 2, y: corner.y + CARD_H / 2 });

/** The line above the playmat, up to the life counter. */
const titleArea = (seatIndex: number): Bounds => ({ ...nameLabelPosition(seatIndex), w: PLAYMAT_W - LIFE_COUNTER_W - GAP, h: NAME_LABEL_HEIGHT });

/** Where cards go when the Spine refuses to take them back: bare table near their owner's library. */
export const placesNearTheLibrary = (library: Point): Point[] => clearSpotsNear(library).map(middleOf);

/**
 * The place after the last one with a card by it: a card comes back on top, so in a gap it could hide the one beside it.
 * Once the last place is taken, the one with the fewest cards.
 */
export function placeForARefusedCard(places: readonly Point[], cards: readonly Point[]): { at: Point; nth: number; allTaken: boolean } {
  const isBy = (place: Point, at: Point) => Math.abs(at.x - place.x) < REFUSED_CARD_STEP && Math.abs(at.y - place.y) < REFUSED_CARD_STEP;
  const cardsBy = places.map((place) => cards.filter((at) => isBy(place, at)).length);
  const fewest = Math.min(...cardsBy);
  const next = cardsBy.map((n) => n > 0).lastIndexOf(true) + 1;
  const nth = next < places.length ? next : cardsBy.indexOf(fewest);
  return { at: places[nth], nth, allTaken: fewest > 0 };
}

export function startSharedTabletop({ slug, spine, reports = log, newId = randomUUID, onSessionRemoved = () => {} }: SharedTabletopOptions): SharedTabletop {
  const aboutTheTable: Attributes = { "table.name": tableNameFromSlug(slug), "table.slug": slug };
  const sessions = new Map<string, Session>();
  const clients = new Map<string, Client>();
  const seats = new Map<string, SeatedPlayer & { seatIndex: number; discards: number }>();
  /** How many times each card has come to the table. */
  const arrivals = new Map<string, number>();
  const outbox = startSpineOutbox(spine, reports, aboutTheTable, (behind) => happen({ kind: "spine is behind", behind }));
  let table: Table = { ...EMPTY_TABLE, zones: [zone("stack", null, stackBounds())] };
  let seq = 0;
  let connections = 0;

  const playerAt = ({ hello }: Session) => (hello?.seatId !== undefined ? seats.get(hello.seatId) : undefined);

  function aboutTheSession(session: Session): Attributes {
    const player = playerAt(session);
    const { hello } = session;
    return {
      ...aboutTheTable,
      "sync.session_id": session.id,
      "sync.client_id": hello?.client,
      "sync.dial": hello?.dial,
      "seat.id": hello?.seatId,
      ...(player ? { "player.name": player.playerName } : { "visitor.name": hello?.visitorName }),
    };
  }

  function send(session: Session, message: ServerMessage) {
    if (session.socket.readyState === OPEN) session.socket.send(JSON.stringify(message));
  }

  function tellEveryone(message: ServerMessage, except?: Session) {
    for (const s of sessions.values()) if (s.hello && s !== except) send(s, message);
  }

  function happen(action: Action, by?: { client: string; n: number }): number {
    table = apply(table, action);
    seq++;
    tellEveryone({ type: "happened", seq, action, by });
    return seq;
  }

  function end(session: Session, code?: number, reason?: string) {
    if (!sessions.delete(session.id)) return;
    clearTimeout(session.idle);
    const client = session.hello && clients.get(session.hello.client);
    if (client?.session === session) client.session = undefined;
    if (session.cursor) tellEveryone({ type: "gone", session: session.id });
    session.socket.close(code, reason);
    onSessionRemoved({ sessionId: session.id, numSessionsRemaining: sessions.size });
  }

  function stayAwake(session: Session) {
    clearTimeout(session.idle);
    session.idle = setTimeout(() => end(session), SILENT_FOR_MS);
  }

  function reportGap(session: Session, missed: Missed) {
    reports.error(missed.retried ? "retry did not heal the gap: a tab plays on, and may show a wrong table" : "gap seen: a tab missed something that happened", {
      ...aboutTheSession(session),
      error: true,
      "gap.expected_seq": missed.expected,
      "gap.got_seq": missed.got,
      "gap.retried": missed.retried,
      "gap.noticed_by": missed.noticedBy,
    });
  }

  const cursorOf = (session: Session) => ({ session: session.id, name: playerAt(session)?.playerName ?? session.hello?.visitorName ?? "a visitor", ...session.cursor! });

  /** Someone else who has this card in their hand. */
  function otherHolder(session: Session, cardId: string): Session | undefined {
    const hands = [...sessions.values()].flatMap((holder) => (holder !== session && holder.cursor ? [{ ...holder.cursor, holder }] : []));
    return handWith(table, hands, cardId)?.holder;
  }

  const aboutTheHolder = (holder: Session | undefined): Attributes =>
    holder ? { "card.in_another_hand": true, "card.holder.session_id": holder.id, "card.holder.name": cursorOf(holder).name, "card.holder.held_ms": Date.now() - holder.heldSince! } : { "card.in_another_hand": false };

  /** Two hands can want one card: the first this hears of has it. */
  const mayHold = (session: Session, holding: Holding) => playerAt(session) !== undefined && heldCard(table, holding) !== undefined && !otherHolder(session, holding.card);

  function point(session: Session, { at, holding }: Pointing) {
    const held = holding && mayHold(session, holding) ? holding : undefined;
    if (!held) session.heldSince = undefined;
    else if (held.card !== session.cursor?.holding?.card) session.heldSince = Date.now();
    session.cursor = { at, holding: held };
    tellEveryone({ type: "cursor", ...cursorOf(session) }, session);
  }

  /** The table hadn't noticed the old connection die, so a card dropped over it is still in this hand when the tab sends the drop again. */
  function takeOverTheHand(session: Session, from: Session) {
    session.cursor = from.cursor;
    session.heldSince = from.heldSince;
    // Before the old one goes, so nobody sees the card go back.
    if (session.cursor) tellEveryone({ type: "cursor", ...cursorOf(session) }, session);
  }

  function isInTheHandOf({ cursor }: Session, { card }: CardOnce): boolean {
    const holding = cursor?.holding;
    return holding?.card === card && heldCard(table, holding) !== undefined;
  }

  function greet(session: Session, hello: Hello) {
    session.hello = hello;
    if (hello.missed) reportGap(session, hello.missed);
    let client = clients.get(hello.client);
    if (!client) clients.set(hello.client, (client = { dial: hello.dial, last: 0 }));
    // The tab has dialed again since, and listens to that connection now.
    if (hello.dial < client.dial) return end(session);
    const replaced = client.session;
    client.dial = hello.dial;
    client.session = session;
    if (replaced && replaced !== session) {
      takeOverTheHand(session, replaced);
      end(replaced);
    }
    const cursors = [...sessions.values()].filter((s) => s !== session && s.cursor).map(cursorOf);
    send(session, { type: "welcome", seq, table: toWire(table), yourLast: client.last, cursors });
  }

  /** Why the table won't do this, or undefined when it will. */
  function objection(session: Session, action: PlayerAction, card: Card | undefined, player: SeatedPlayer | undefined, holder: Session | undefined): string | undefined {
    if (!player) return "only a seated player can act on cards";
    if (departingCard(table, action)) return "that card is on its way back to its library";
    if (!card) return "that card has left the table";
    if (holder) return "another player holds that card";
    if ((action.kind === "move card" || action.kind === "return card") && !isInTheHandOf(session, action)) return "that card isn't in your hand any more";
    if (action.kind === "return card" && !canGoBack(card)) return "that card can't go back: the Shuffler didn't say which it is";
    return undefined;
  }

  /** What the action asks of the card. A move says its own zones. */
  function aboutTheChange(action: PlayerAction, card: Card): Attributes {
    const where = { "card.zone": card.zone?.kind ?? "bare table" };
    switch (action.kind) {
      case "tap card":
        return { ...where, "card.tapped": action.tapped };
      case "transform card":
        return { ...where, "card.face": action.face, "card.face_down": card.faceDown, "card.has_printed_back": hasPrintedBack(card) };
      case "turn card over":
        return { ...where, "card.face": card.face, "card.face_down": action.faceDown };
      case "bring card to front":
        return where;
      case "move card":
      case "return card":
        return {};
    }
  }

  function decide(session: Session, { action, n }: Act, holder: Session | undefined, span: Span): Decision {
    const player = playerAt(session);
    const card = cardNamed(table, action);
    if (card) span.setAttributes(aboutTheChange(action, card));
    const why = objection(session, action, card, player, holder);
    if (why !== undefined || !player || !card) return { outcome: "refused", reason: why ?? "" };

    const nothingChanges = whyNothingChanges(table, action);
    if (nothingChanges !== undefined) return { outcome: "no change", reason: nothingChanges };

    const envelope = spineEnvelope(action, card, table, player, slug, newId());
    const valid = validateIncomingEvent(envelope, envelope.name);
    if (!valid.ok) {
      span.setAttributes({ error: true, "contract.error": valid.error });
      reports.error("a player's action makes an event the contract refuses", { ...aboutTheSession(session), error: true, "event.name": envelope.name, "contract.error": valid.error });
      return { outcome: "refused", reason: "the Spine wouldn't understand it" };
    }

    span.setAttributes({ "event.id": envelope.id, "event.name": envelope.name, "event.significance": envelope.significance });
    if (action.kind === "move card") {
      const zone = zoneFor(table, card, action.pointer);
      span.setAttributes({ "card.zone.from": card.zone?.kind ?? "bare table", "card.zone.to": zone?.kind ?? "bare table", "card.middle_elsewhere": !sameZone(zone, zoneFor(table, card, action.to)), "card.tapped": card.tapped, "card.turned_upright": card.tapped && !landed(table, card, action).tapped });
    }
    const accepted = happen(action, { client: session.hello!.client, n });
    const cause = trace.setSpan(ROOT_CONTEXT, span);
    outbox.add(envelope, cause, (outcome) => action.kind === "return card" && context.with(cause, () => returnSettled(action, outcome, envelope.id)));
    return { outcome: "accepted", seq: accepted };
  }

  /** The Spine has answered for a return. It changes nothing if the Shuffler has had the card since. */
  function returnSettled({ card: instanceId, arrival }: CardOnce, outcome: "heard" | "refused", eventId: string) {
    const once = { card: instanceId, arrival };
    const card = departingCard(table, once);
    if (!card) return;
    if (outcome === "heard") return void happen({ kind: "return heard", ...once });
    const library = table.zones.find((z) => z.kind === "library" && z.seatId === card.owner);
    const place = library && placeForARefusedCard(placesNearTheLibrary(library), [...table.cards.values()].map(({ at }) => at));
    const back: Card = { ...card, arrival: nextArrival(once.card), at: place?.at ?? card.at, zone: null };
    happen({ kind: "return failed", card: back });
    reports.warn("put a refused card back on the table", {
      ...aboutTheTable,
      "card.instance_id": back.instanceId,
      "card.arrival": back.arrival,
      "card.owner": back.owner,
      "event.id": eventId,
      // Counted from 1, the nearest to the library.
      ...(place ? { "refused_return.place": place.nth + 1, "refused_return.all_places_taken": place.allTaken } : {}),
    });
  }

  function act(session: Session, message: Act) {
    const client = clients.get(session.hello!.client)!;
    if (message.n <= client.last) return;
    if (message.n > client.last + 1) {
      reports.error("a tab's action never arrived; closing its connection so it sends them again", { ...aboutTheSession(session), error: true, "action.expected_n": client.last + 1, "action.n": message.n });
      return end(session);
    }
    client.last = message.n;
    const { action, n, traceparent } = message;
    const cause = propagation.extract(ROOT_CONTEXT, traceparent ? { traceparent } : {});
    const span = tracer.startSpan(
      "shared tabletop action",
      { kind: SpanKind.SERVER, attributes: { ...aboutTheSession(session), "action.name": action.kind, "action.n": n, "card.instance_id": action.card, "card.arrival": action.arrival } },
      cause
    );
    context.with(trace.setSpan(cause, span), () => answer(session, message, span));
    span.end();
  }

  function answer(session: Session, message: Act, span: Span) {
    const { action, n } = message;
    const holder = otherHolder(session, action.card);
    span.setAttributes({ ...aboutTheHolder(holder), "card.departing": departingCard(table, action) !== undefined, "spine.behind": table.spineIsBehind, "outbox.depth": outbox.waiting() });
    const decision = decide(session, message, holder, span);
    span.setAttribute("action.outcome", decision.outcome);
    if (decision.outcome === "accepted") span.setAttribute("action.seq", decision.seq);
    else {
      span.setAttribute("action.refused_because", decision.reason);
      if (decision.outcome === "refused") reports.warn("refused a player's action", { ...aboutTheSession(session), "action.name": action.kind, "action.n": n, "action.refused_because": decision.reason, "card.instance_id": action.card, ...(holder ? aboutTheHolder(holder) : {}) });
      send(session, { type: "refused", n, reason: decision.reason });
    }
  }

  function hear(session: Session, text: string) {
    if (!sessions.has(session.id)) return;
    stayAwake(session);
    const message = parseClientMessage(text);
    if (message.type === "out of date") {
      if (message.missed) reportGap(session, message.missed);
      reports.info("told an out-of-date tab to reload", aboutTheSession(session));
      return end(session, RELOAD_CLOSE_CODE, "reload the page");
    }
    if (message.type === "malformed") {
      reports.error("a tab sent something the shared tabletop can't read; closing its connection", { ...aboutTheSession(session), error: true });
      return end(session);
    }
    if (message.type === "hello") return greet(session, message);
    // Its hello got lost: it will dial again.
    if (!session.hello) return end(session);
    switch (message.type) {
      case "act":
        return act(session, message);
      case "cursor":
        return point(session, message);
      case "missed":
        return reportGap(session, message.missed);
      case "ping":
        return send(session, { type: "pong", seq });
    }
  }

  function nextArrival(instanceId: string): number {
    const arrival = (arrivals.get(instanceId) ?? 0) + 1;
    arrivals.set(instanceId, arrival);
    return arrival;
  }

  function arrive(card: ArrivingCard, corner: Point, zone: ZoneName) {
    happen({ kind: "card arrives", card: { ...card, arrival: nextArrival(card.instanceId), at: middleOf(corner), zone, tapped: false } });
  }

  return {
    connect(socket) {
      const session: Session = { id: `session-${++connections}`, socket };
      sessions.set(session.id, session);
      stayAwake(session);
      socket.addEventListener("message", (event) => hear(session, String(event.data)));
      socket.addEventListener("close", () => end(session));
      socket.addEventListener("error", () => end(session));
      return session.id;
    },
    seatJoins({ seatId, seatIndex, playerName, ...look }, commanders = []) {
      if (seats.has(seatId)) return false;
      const { deckName = null, playmatImageUrl = null, cardBackImageUrl = null, sleeveColor = null, primaryColor = null, secondaryColor = null } = look;
      seats.set(seatId, { seatId, seatIndex, playerName, discards: 0 });
      happen({
        kind: "seat joins",
        seat: { seatId, playerName, deckName, playmatImageUrl, cardBackImageUrl: sleeveColor ? null : cardBackImageUrl, sleeveColor, primaryColor, secondaryColor, titleArea: titleArea(seatIndex) },
        zones: [
          zone("playmat", seatId, playmatBounds(seatIndex)),
          zone("library", seatId, libraryBounds(seatIndex)),
          zone("command", seatId, commandZoneBounds(seatIndex)),
          zone("graveyard", seatId, graveyardBounds(seatIndex)),
          zone("exile", seatId, exileBounds(seatIndex)),
        ],
      });
      commanders.forEach((card, slot) => arrive(card, commandZoneCardPosition(seatIndex, slot, commanders.length as 1 | 2), { kind: "command", seatId }));
      return true;
    },
    cardArrives(card, onto = "stack") {
      const seat = seats.get(card.owner);
      if (!seat) return "no seat";
      if (table.cards.has(card.instanceId)) return "already here";
      if (onto === "graveyard") arrive(card, graveyardCardPosition(seat.seatIndex, seat.discards++), { kind: "graveyard", seatId: card.owner });
      else {
        const alreadyThere = [...table.cards.values()].filter((c) => c.owner === card.owner && isOverTheStack(table, c.at)).length;
        arrive(card, stackCardPosition(seat.seatIndex, alreadyThere), { kind: "stack", seatId: null });
      }
      return "landed";
    },
    cardTakenBack(instanceId) {
      const card = table.cards.get(instanceId) ?? table.departing.get(instanceId);
      if (!card) return false;
      happen({ kind: "card taken back", card: instanceId, arrival: card.arrival });
      return true;
    },
    table: () => table,
    activeSessionCount: () => sessions.size,
    untold: () => outbox.waiting(),
  };
}
