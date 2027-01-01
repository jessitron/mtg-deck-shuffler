import type { Card, Point, Table } from "../../../src/shared/sharedTabletop/table";
import { aboveTheLibrary } from "../../../src/server/sharedTabletop/tableServer";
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
  /** The Spine refuses the event it's hearing now; `nth` counts the events that have reached it. */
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
}

interface Accepted {
  player: string;
  kind: string;
  card: string;
  from: Spot;
  to?: Spot;
  /** The Shuffler has had the card since. */
  overtaken?: boolean;
}

/** Whoever picks a card up first has it until they let go, or anyone moves it. */
interface Hand {
  player: string;
  card: string;
  arrival: number;
  from: Point;
  at: Point;
}

type Seen = { client?: string; dial?: number; seatId?: string };

const zoneInWords = (kind: string, seatId: string | null) => (seatId === null ? kind : `${kind} of ${seatId}`);

export function startSharedTabletopModel(server: () => Table, seated: (seatId: string | undefined) => string | undefined): SharedTabletopModel {
  const cards = new Map<string, Spot>();
  const owners = new Map<string, string>();
  const arrivals = new Map<string, number>();
  const connections = new Map<number, Seen>();
  const newestDial = new Map<string, number>();
  const handled = new Map<string, "accepted" | "refused">();
  const ended = new Set<string>();
  const hands = new Map<string, Hand>();
  const accepted: Accepted[] = [];
  const violations: string[] = [];
  const acts: Record<string, number> = {};
  const answers: Record<string, number> = {};
  const count = (into: Record<string, number>, what: string) => (into[what] = (into[what] ?? 0) + 1);

  const serversCards = () => [...server().cards].map(([k, { arrival, at, zone }]): [string, Spot] => [k, { arrival, at, zone: zone && zoneInWords(zone.kind, zone.seatId) }]);
  const show = (all: Iterable<[string, Spot]>) => new Map([...all].map(([k, c]) => [k, `arrival ${c.arrival} at ${c.at.x},${c.at.y} in ${c.zone}`]));
  function differing(): string[] {
    const mine = show(cards);
    const theirs = show(serversCards());
    return [...new Set([...mine.keys(), ...theirs.keys()])].filter((k) => mine.get(k) !== theirs.get(k)).map((k) => `${k} (the server: ${theirs.get(k) ?? "gone"}; the model: ${mine.get(k) ?? "gone"})`);
  }
  function adopt() {
    cards.clear();
    for (const [k, c] of serversCards()) cards.set(k, c);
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

  /** The Shuffler has the card now, so a late refusal of its return must not put it back. */
  const overtake = (card: string) => accepted.forEach((a) => a.card === card && (a.overtaken = true));

  function heardAct(connection: Connection, { n, action }: { n: number; action: { kind: string; card: string; arrival: number; to?: Point; pointer?: Point } }) {
    const from = connections.get(connection.id);
    const label = `${connection.client} ${action.kind} ${action.card} (#${n})`;
    // Its hello never came, or a newer connection has taken over, or an earlier action is missing: the server hangs up.
    if (from?.client === undefined || from.dial! < newestDial.get(from.client)! || (n > 1 && !handled.has(`${from.client}#${n - 1}`))) count(acts, "not listened to");
    else if (handled.has(`${from.client}#${n}`)) count(acts, "repeated");
    else {
      const player = seated(from.seatId);
      const spot = cards.get(action.card);
      const here = spot?.arrival === action.arrival ? spot : undefined;
      if (player === undefined || !here) {
        handled.set(`${from.client}#${n}`, "refused");
        count(acts, player === undefined ? "refused: no seat" : "refused: card gone");
      } else {
        handled.set(`${from.client}#${n}`, "accepted");
        count(acts, action.kind);
        const to = action.kind === "return card" ? undefined : { arrival: here.arrival, at: action.to!, zone: whereThePointerPuts(here, action.pointer!) };
        accepted.push({ player, kind: action.kind, card: action.card, from: here, to });
        if (to) cards.set(action.card, to);
        else cards.delete(action.card);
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

  return {
    observer: {
      serverReceived(connection, text) {
        const m = JSON.parse(text);
        if (ended.has(connection.sessionId)) {
          count(acts, "said on an ended session");
          hold(`${connection.client} speaks on an ended session`);
        } else if (m.type === "hello") {
          connections.set(connection.id, { client: m.client, dial: m.dial, seatId: m.seatId });
          newestDial.set(m.client, Math.max(newestDial.get(m.client) ?? 0, m.dial));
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
        cards.set(card, { arrival, at: theirs.at, zone: "stack" });
        owners.set(card, theirs.owner);
      }
      hold(`${card} arrives`);
    },
    cardTakenBack(card) {
      overtake(card);
      cards.delete(card);
      hold(`${card} is taken back`);
    },
    spineRefuses(nth) {
      const a = accepted[nth];
      if (a?.kind !== "return card" || a.overtaken || cards.has(a.card)) return;
      a.overtaken = true;
      const owner = owners.get(a.card)!;
      const library = server().zones.find((z) => z.kind === "library" && z.seatId === owner)!;
      const arrival = (arrivals.get(a.card) ?? 0) + 1;
      arrivals.set(a.card, arrival);
      cards.set(a.card, { arrival, at: aboveTheLibrary(library), zone: null });
    },
    untrueToTheSpine(reached) {
      const move = (from: string, to: string) => `from ${from} to ${to}`;
      const spot = ({ x, y }: Point, zone: string | null) => `${x},${y} in ${zone}`;
      const told = ({ x, y, zone }: Point & { zone: { kind: string; seat?: string } | null }) => spot({ x, y }, zone && zoneInWords(zone.kind, zone.seat ?? null));
      const should = accepted.map(({ player, card, from, to }) => (to ? `${player}: card.moved ${card} ${move(spot(from.at, from.zone), spot(to.at, to.zone))}` : `${player}: card.returned ${card} from ${from.zone?.split(" ")[0]}`));
      const did = reached.map(({ name, initiator: { playerName }, payload }) => `${playerName}: ${name} ${payload.card.instanceId} ${name === "card.moved" ? move(told(payload.from), told(payload.to)) : `from ${payload.fromZone}`}`);
      return Array.from({ length: Math.max(should.length, did.length) }, (_, i) => i)
        .filter((i) => should[i] !== did[i])
        .map((i) => `event ${i}: the table accepted "${should[i] ?? "nothing"}", and the Spine got "${did[i] ?? "nothing"}"`);
    },
    checkTable: hold,
    violations: () => [...violations],
    stats: () => ({ acts, answers }),
  };
}
