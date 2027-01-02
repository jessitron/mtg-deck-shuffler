import type { Card, Point, Table } from "../../../src/shared/sharedTabletop/table";
import { placesNearTheLibrary } from "../../../src/server/sharedTabletop/tableServer";
import type { Envelope } from "../../../src/server/contractValidation";
import type { TableModel } from "../harnessTable";
import type { Connection, WireObserver } from "../network";
import { holds } from "./hands";

/**
 * O2 for the shared tabletop: a dumb model of the table, kept apart from the code under test. It watches
 * the wire at the server's edge, decides for itself what each action should do, and holds the
 * server's table to that. It also knows what the Spine should have heard: every accepted action,
 * once, in order, naming its player.
 */
export interface SharedTabletopModel extends TableModel {
  readonly observer: WireObserver;
  /** The server let this session go: nothing it says counts any more. Its tab dials again and repeats itself. */
  sessionEnded(sessionId: string): void;
  cardArrived(card: string): void;
  cardTakenBack(card: string): void;
  /** The table is about to learn that the Spine has this return; `nth` counts the returns that have reached it. */
  spineHeard(nth: number): void;
  /** The Spine refuses the event it's hearing now. */
  spineRefuses(nth: number): void;
  /** The cards others hold, as this player should see them. */
  hands(player: string): string[];
  /** What's wrong with the events that reached the Spine, once none is on its way. */
  untrueToTheSpine(reached: ReadonlyArray<Envelope<any>>): string[];
}

interface Spot {
  arrival: number;
  at: Point;
  /** "graveyard of seat-0", or null on bare table. */
  zone: string | null;
  tapped: boolean;
  face: "front" | "back";
  faceDown: boolean;
}

/** What the Shuffler says of a card it sends. */
export interface Dealt {
  face: "front" | "back";
  faceDown: boolean;
  hasPrintedBack: boolean;
}

interface Accepted {
  player: string;
  kind: string;
  card: string;
  from: Spot;
  /** Undefined once it has gone back. */
  to?: Spot;
  /** The Shuffler has had the card since. */
  overtaken?: boolean;
}

/** Whoever picks a card up first has it until they let go, and no other player can act on it. */
interface Hand {
  player: string;
  card: string;
  arrival: number;
  from: Point;
  at: Point;
}

interface Action {
  kind: string;
  card: string;
  arrival: number;
  to?: Point;
  pointer?: Point;
  tapped?: boolean;
  face?: "front" | "back";
  faceDown?: boolean;
}

type Seen = { client?: string; dial?: number; seatId?: string };

const zoneInWords = (kind: string, seatId: string | null) => (seatId === null ? kind : `${kind} of ${seatId}`);

export function startSharedTabletopModel(server: () => Table, seated: (seatId: string | undefined) => string | undefined, dealt: (card: string) => Dealt): SharedTabletopModel {
  const cards = new Map<string, Spot>();
  /** Returned, and the Spine hasn't said it knows. */
  const departing = new Map<string, Spot>();
  const owners = new Map<string, string>();
  const arrivals = new Map<string, number>();
  const connections = new Map<number, Seen>();
  const newestDial = new Map<string, number>();
  const handled = new Map<string, "accepted" | "refused">();
  const ended = new Set<string>();
  const hands = new Map<string, Hand>();
  /** The session each tab spoke on last. */
  const sessionOf = new Map<string, string>();
  /** The hand a tab still has here as it dials again. */
  let handedOver: Hand | undefined;
  const accepted: Accepted[] = [];
  const violations: string[] = [];
  const acts: Record<string, number> = {};
  const answers: Record<string, number> = {};
  const count = (into: Record<string, number>, what: string) => (into[what] = (into[what] ?? 0) + 1);

  const spots = (held: Table["cards"]) => [...held].map(([k, { arrival, at, zone, tapped, face, faceDown }]): [string, Spot] => [k, { arrival, at, zone: zone && zoneInWords(zone.kind, zone.seatId), tapped, face, faceDown }]);
  const serversCards = () => spots(server().cards);
  const serversDeparting = () => spots(server().departing);
  const show = (all: Iterable<[string, Spot]>) => new Map([...all].map(([k, c]) => [k, `arrival ${c.arrival} at ${c.at.x},${c.at.y} in ${c.zone}${c.tapped ? ", tapped" : ""}, ${c.face} up${c.faceDown ? ", face down" : ""}`]));
  function differing(): string[] {
    const leaving = (all: Iterable<[string, Spot]>) => [...show(all)].map(([k, spot]): [string, string] => [`departing ${k}`, spot]);
    const mine = new Map([...show(cards), ...leaving(departing)]);
    const theirs = new Map([...show(serversCards()), ...leaving(serversDeparting())]);
    const wrong = [...new Set([...mine.keys(), ...theirs.keys()])].filter((k) => mine.get(k) !== theirs.get(k)).map((k) => `${k} (the server: ${theirs.get(k) ?? "gone"}; the model: ${mine.get(k) ?? "gone"})`);
    const [order, theirOrder] = [cards, server().cards].map((all) => [...all.keys()].join());
    return wrong.length || order === theirOrder ? wrong : [`which card lies on which (bottom to top, the server: ${theirOrder}; the model: ${order})`];
  }
  function adopt() {
    cards.clear();
    for (const [k, c] of serversCards()) cards.set(k, c);
    departing.clear();
    for (const [k, c] of serversDeparting()) departing.set(k, c);
  }
  function hold(when: string) {
    const wrong = differing();
    if (wrong.length) violations.push(`${when}: the server's table is wrong about ${wrong.join(", ")}`);
    adopt();
  }

  /** The zone under the pointer, wherever the card lies. Nothing goes onto the Stack, and what's on it leaves only when the pointer does. */
  function whereThePointerPuts(card: Spot, { x, y }: Point): string | null {
    const under = server().zones.find((z) => x >= z.x && x <= z.x + z.w && y >= z.y && y <= z.y + z.h);
    if (!under || (under.kind === "stack" && card.zone !== "stack")) return null;
    return zoneInWords(under.kind, under.seatId);
  }

  /** A card comes into a graveyard or exile upright. One that's there already stays as it is. */
  const uprightIfDiscarded = (before: Spot, after: Spot): Spot => (after.zone !== before.zone && /^(graveyard|exile) /.test(after.zone ?? "") ? { ...after, tapped: false } : after);

  const putOnTop = (card: string, spot: Spot) => void (cards.delete(card), cards.set(card, spot));

  /** What the card is once the action is done: undefined when it has gone back, "the same" when it asked for what's so already, "impossible" when no card like it can. */
  function after({ kind, card, to, pointer, tapped, face, faceDown }: Action, here: Spot): Spot | undefined | "the same" | "impossible" {
    switch (kind) {
      case "return card":
        return undefined;
      case "move card":
        return uprightIfDiscarded(here, { ...here, at: to!, zone: whereThePointerPuts(here, pointer!) });
      case "tap card":
        return here.tapped === tapped ? "the same" : { ...here, tapped: tapped! };
      case "transform card":
        if (!dealt(card).hasPrintedBack || here.faceDown) return "impossible";
        return here.face === face ? "the same" : { ...here, face: face! };
      case "turn card over":
        return here.faceDown === faceDown ? "the same" : { ...here, faceDown: faceDown! };
      case "bring card to front":
        return [...cards.keys()].at(-1) === card ? "the same" : here;
      default:
        throw new Error(`the model doesn't know how to ${kind}`);
    }
  }

  const returns = () => accepted.filter((a) => a.kind === "return card");

  /** The Shuffler has the card now, so a late refusal of its return must not put it back. */
  function overtake(card: string) {
    departing.delete(card);
    accepted.forEach((a) => a.card === card && (a.overtaken = true));
  }

  function heardAct(connection: Connection, { n, action }: { n: number; action: Action }) {
    const from = connections.get(connection.id);
    const label = `${connection.client} ${action.kind} ${action.card} (#${n})`;
    // Its hello never came, or a newer connection has taken over, or an earlier action is missing: the server hangs up.
    if (from?.client === undefined || from.dial! < newestDial.get(from.client)! || (n > 1 && !handled.has(`${from.client}#${n - 1}`))) count(acts, "not listened to");
    else if (handled.has(`${from.client}#${n}`)) count(acts, "repeated");
    else {
      const player = seated(from.seatId);
      const spot = cards.get(action.card);
      const here = spot?.arrival === action.arrival ? spot : undefined;
      const inAnothersHand = here && [...hands].some(([session, hand]) => session !== connection.sessionId && hand.card === action.card && inHand(hand));
      const mine = hands.get(connection.sessionId);
      const notInMyHand = ["move card", "return card"].includes(action.kind) && !(mine?.card === action.card && inHand(mine));
      if (player === undefined || !here || inAnothersHand || notInMyHand) {
        handled.set(`${from.client}#${n}`, "refused");
        count(acts, player === undefined ? "refused: no seat" : !here ? "refused: card gone" : inAnothersHand ? "refused: in another's hand" : "refused: not in their hand");
      } else {
        const to = after(action, here);
        const wontHappen = to === "the same" || to === "impossible";
        handled.set(`${from.client}#${n}`, wontHappen ? "refused" : "accepted");
        if (wontHappen) count(acts, `${action.kind}: ${to === "the same" ? "no change" : to}`);
        else {
          count(acts, action.kind);
          accepted.push({ player, kind: action.kind, card: action.card, from: here, to });
          if (!to) {
            cards.delete(action.card);
            departing.set(action.card, { ...here, at: action.to! });
          } else if (["tap card", "transform card", "turn card over"].includes(action.kind)) cards.set(action.card, to);
          else putOnTop(action.card, to);
        }
      }
    }
    hold(label);
  }

  const inHand = ({ card, arrival, from }: Pick<Hand, "card" | "arrival" | "from">) => {
    const spot = cards.get(card);
    return spot?.arrival === arrival && spot.at.x === from.x && spot.at.y === from.y;
  };

  function heardCursor({ id, sessionId }: Connection, { at, holding }: { at: Point; holding?: { card: string; arrival: number; from: Point; grab: Point } }) {
    const player = seated(connections.get(id)?.seatId);
    hands.delete(sessionId);
    if (!holding || player === undefined || !inHand(holding)) return;
    const { card, arrival, from, grab } = holding;
    if ([...hands.values()].some((h) => h.card === card && inHand(h))) return void count(acts, "held by another already");
    count(acts, "held");
    hands.set(sessionId, { player, card, arrival, from, at: { x: at.x + grab.x, y: at.y + grab.y } });
  }

  /** Beyond every card that lies there. When the last place has one, the emptiest place, the first of those. */
  function nextPlace(places: readonly Point[]): Point {
    const between = Math.abs(places[1].x - places[0].x);
    const crowd = places.map((p) => [...cards.values()].filter(({ at }) => Math.max(Math.abs(at.x - p.x), Math.abs(at.y - p.y)) < between).length);
    let beyond = places.length;
    while (beyond > 0 && crowd[beyond - 1] === 0) beyond--;
    return places[beyond < places.length ? beyond : crowd.indexOf(Math.min(...crowd))];
  }

  return {
    observer: {
      serverReceives(_connection, text) {
        const m = JSON.parse(text);
        handedOver = m.type === "hello" ? hands.get(sessionOf.get(m.client) ?? "") : undefined;
      },
      serverReceived(connection, text) {
        const m = JSON.parse(text);
        if (ended.has(connection.sessionId)) {
          count(acts, "said on an ended session");
          hold(`${connection.client} speaks on an ended session`);
        } else if (m.type === "hello") {
          connections.set(connection.id, { client: m.client, dial: m.dial, seatId: m.seatId });
          if (m.dial < (newestDial.get(m.client) ?? 0)) return;
          newestDial.set(m.client, m.dial);
          sessionOf.set(m.client, connection.sessionId);
          if (handedOver) {
            hands.set(connection.sessionId, handedOver);
            count(acts, "took over the hand of a dead connection");
          }
        } else if (m.type === "act") heardAct(connection, m);
        else if (m.type === "cursor") heardCursor(connection, m);
      },
      clientReceived(connection, text) {
        const m = JSON.parse(text);
        const me = connections.get(connection.id)?.client;
        const said = m.type === "refused" ? "refused" : m.type === "happened" && m.by?.client === me ? "accepted" : undefined;
        if (!said) return;
        count(answers, said);
        const n = said === "refused" ? m.n : m.by.n;
        const did = handled.get(`${me}#${n}`);
        if (did !== said) violations.push(`${connection.client} was told action #${n} was ${said}, but it was ${did ?? "never handled"}`);
      },
    },
    sessionEnded(sessionId) {
      ended.add(sessionId);
      hands.delete(sessionId);
    },
    hands: (player) => [...hands.values()].filter((h) => h.player !== player && inHand(h)).map((h) => holds(h.player, h.card, h.at)),
    cardArrived(card) {
      overtake(card);
      const theirs: Card | undefined = server().cards.get(card);
      const arrival = (arrivals.get(card) ?? 0) + 1;
      arrivals.set(card, arrival);
      if (!theirs || cards.has(card)) violations.push(`${card} arrived, and the server ${theirs ? "had it already" : "doesn't have it"}`);
      else {
        cards.set(card, { arrival, at: theirs.at, zone: "stack", tapped: false, face: dealt(card).face, faceDown: dealt(card).faceDown });
        owners.set(card, theirs.owner);
      }
      hold(`${card} arrives`);
    },
    cardTakenBack(card) {
      overtake(card);
      cards.delete(card);
      hold(`${card} is taken back`);
    },
    spineHeard(nth) {
      const a = returns()[nth];
      if (a && departing.get(a.card)?.arrival === a.from.arrival) departing.delete(a.card);
    },
    spineRefuses(nth) {
      const a = returns()[nth];
      if (!a || a.overtaken || cards.has(a.card)) return;
      departing.delete(a.card);
      a.overtaken = true;
      const owner = owners.get(a.card)!;
      const library = server().zones.find((z) => z.kind === "library" && z.seatId === owner)!;
      const arrival = (arrivals.get(a.card) ?? 0) + 1;
      arrivals.set(a.card, arrival);
      cards.set(a.card, { ...a.from, arrival, at: nextPlace(placesNearTheLibrary(library)), zone: null });
    },
    untrueToTheSpine(reached) {
      const move = (from: string, to: string) => `from ${from} to ${to}`;
      const spot = ({ x, y }: Point, zone: string | null) => `${x},${y} in ${zone}`;
      const told = ({ x, y, zone }: Point & { zone: { kind: string; seat?: string } | null }) => spot({ x, y }, zone && zoneInWords(zone.kind, zone.seat ?? null));
      const shouldHear = ({ kind, from, to }: Accepted, card: string) => {
        if (kind === "move card") return `card.moved ${card} ${move(spot(from.at, from.zone), spot(to!.at, to!.zone))}`;
        if (kind === "return card") return `card.returned ${card} from ${from.zone?.split(" ")[0]}`;
        if (kind === "transform card") return `card.transformed ${card} in ${from.zone}, ${to!.face} up`;
        if (kind === "turn card over") return to!.faceDown ? `card.turned-face-down ${card} in ${from.zone}` : `card.turned-face-up ${card} in ${from.zone}, ${to!.face} up`;
        return `${kind === "bring card to front" ? "card.brought-to-front" : to!.tapped ? "card.tapped" : "card.untapped"} ${card} in ${from.zone}`;
      };
      const heard = (name: string, payload: any) => {
        if (name === "card.moved") return move(told(payload.from), told(payload.to));
        return name === "card.returned" ? `from ${payload.fromZone}` : `in ${payload.zone && zoneInWords(payload.zone.kind, payload.zone.seat ?? null)}${payload.face ? `, ${payload.face} up` : ""}`;
      };
      const should = accepted.map((a) => `${a.player}: ${shouldHear(a, a.card)}`);
      const did = reached.map(({ name, initiator: { playerName }, payload }) => `${playerName}: ${name} ${payload.card.instanceId} ${heard(name, payload)}`);
      return Array.from({ length: Math.max(should.length, did.length) }, (_, i) => i)
        .filter((i) => should[i] !== did[i])
        .map((i) => `event ${i}: the table accepted "${should[i] ?? "nothing"}", and the Spine got "${did[i] ?? "nothing"}"`);
    },
    checkTable: hold,
    violations: () => [...violations],
    stats: () => ({ acts, answers }),
  };
}
