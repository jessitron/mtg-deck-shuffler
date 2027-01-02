import { apply, whatAClickMeans, whatADropMeans, whyNothingChanges, type Card, type PlayerAction, type Point, type Table } from "../../shared/sharedTabletop/table.js";
import { centreOf, fromWire, handWith, heldCard, PING_EVERY_MS, PROTOCOL_VERSION, RELOAD_CLOSE_CODE, type ClientMessage, type Cursor, type Holding, type Missed, type Pointing, type ServerMessage } from "../../shared/sharedTabletop/protocol.js";

/** The port to the network: one call dials one connection. */
export interface SharedTabletopNetwork {
  dial(handlers: { opened(): void; received(text: string): void; closed(code?: number): void }, caller: Caller): SharedTabletopConnection;
}

/** Who is dialing, for telemetry. The hello is what the server believes. */
export interface Caller {
  readonly client: string;
  readonly dial: number;
  readonly seatId?: string;
}

export interface SharedTabletopConnection {
  send(text: string): void;
  /** Hangs up. Nothing more comes from it. */
  hangUp(): void;
}

export interface SharedTabletopClientOptions {
  network: SharedTabletopNetwork;
  /** From the table link's `?seat=`. Without one, this is a visitor, who watches. */
  seatId?: string;
  visitorName?: string;
  newId?: () => string;
  /** This tab missed something that happened. */
  onGap?: (missed: Missed) => void;
  /** Something its player sees has changed. */
  onChange?: () => void;
  /** The trace an action belongs to, if any. */
  traceparent?: () => string | undefined;
}

type Outcome = "done" | "not loaded" | "watching" | "nothing to act on" | "in another hand";
/** "lost the connection": it took the card out of their hand. */
export type DropOutcome = Outcome | "lost the connection";
/** "no change": the table would be the same. */
export type ActOutcome = Outcome | "no change";

/** A tab's side of the table: what its player sees, and what they do. */
export interface SharedTabletopClient {
  /** The table as the player sees it: the server's, with this player's own waiting actions on top. Undefined until it loads. */
  table(): Table | undefined;
  cursors(): readonly Cursor[];
  /** The other player who has this card in their hand. Nobody else can act on it. */
  heldBy(cardId: string): Cursor | undefined;
  /** The card in this player's hand, from `pointAt`. Losing the connection empties it, and it stays empty until the next one. */
  holding(): Holding | undefined;
  /** The player lets go of the card in their hand, with the pointer here. */
  drop(pointer: Point): DropOutcome;
  /** The player clicks a card, as it was when they pressed. If it has moved or left since, nothing happens. */
  click(pressed: Card): ActOutcome;
  /** The player chooses this from the card's menu, the card as they see it. As with a click, nothing happens once it has moved or left. */
  choose(seen: Card, action: PlayerAction): ActOutcome;
  /** Where the player points, and the card in their hand. Without a connection there's no hand to hold it. */
  pointAt(at: Point, holding?: Holding): void;
  /** The server has welcomed this connection. */
  isConnected(): boolean;
  /** The page is out of date, and the server won't have it. */
  mustReload(): boolean;
  /** Actions the server hasn't answered. */
  waiting(): number;
  close(): void;
}

interface Waiting {
  readonly n: number;
  readonly action: PlayerAction;
  readonly traceparent?: string;
  sentAt: number;
}

interface Dialed {
  connection?: SharedTabletopConnection;
  dialedAt: number;
  welcomed: boolean;
  heardAt: number;
  pingedAt: number;
}

const ANSWER_WITHIN_MS = 5_000;
const CHECK_EVERY_MS = 1_000;
const REDIAL_MIN_MS = 500;
const REDIAL_MAX_MS = 2_000;

export function startSharedTabletopClient({ network, seatId, visitorName, newId = () => crypto.randomUUID(), onGap = () => {}, onChange = () => {}, traceparent = () => undefined }: SharedTabletopClientOptions): SharedTabletopClient {
  const client = newId();
  let confirmed: Table | undefined;
  let shown: Table | undefined;
  /** The last thing that happened, as this tab heard. */
  let seq = 0;
  let waiting: Waiting[] = [];
  let lastN = 0;
  let cursors = new Map<string, Cursor>();
  let myCursor: Pointing | undefined;
  let line: Dialed | undefined;
  let dials = 0;
  let redial: ReturnType<typeof setTimeout> | undefined;
  let over = false;
  let outOfDate = false;
  /** The gap this tab reconnects for, told to the server until it welcomes the tab. */
  let missed: Missed | undefined;
  /** It has reconnected for a gap, and heard nothing in order since. */
  let retrying = false;

  function show() {
    shown = confirmed && waiting.reduce<Table>((t, w) => apply(t, w.action), confirmed);
    onChange();
  }

  const say = (message: ClientMessage) => line?.connection?.send(JSON.stringify(message));

  function sendAct(w: Waiting) {
    w.sentAt = Date.now();
    say({ type: "act", n: w.n, action: w.action, traceparent: w.traceparent });
  }

  function dial() {
    redial = undefined;
    const mine: Dialed = { dialedAt: Date.now(), welcomed: false, heardAt: Date.now(), pingedAt: Date.now() };
    line = mine;
    dials++;
    const caller: Caller = { client, dial: dials, seatId };
    mine.connection = network.dial({
      opened() {
        if (line === mine) say({ type: "hello", protocol: PROTOCOL_VERSION, client, dial: dials, seatId, visitorName, missed, traceparent: traceparent() });
      },
      received(text) {
        if (line !== mine) return;
        mine.heardAt = Date.now();
        hear(mine, JSON.parse(text) as ServerMessage);
      },
      closed(code) {
        if (line !== mine) return;
        loseTheLine();
        if (code === RELOAD_CLOSE_CODE) {
          outOfDate = true;
          close();
        } else dialSoon();
      },
    }, caller);
  }

  function dialSoon() {
    if (over || redial) return;
    redial = setTimeout(dial, REDIAL_MIN_MS + Math.random() * (REDIAL_MAX_MS - REDIAL_MIN_MS));
  }

  function loseTheLine() {
    line = undefined;
    if (myCursor) myCursor = { at: myCursor.at };
    onChange();
  }

  function hangUp() {
    line?.connection?.hangUp();
    loseTheLine();
  }

  function hear(from: Dialed, message: ServerMessage) {
    if (message.type === "welcome") {
      from.welcomed = true;
      missed = undefined;
      seq = message.seq;
      confirmed = fromWire(message.table);
      cursors = new Map(message.cursors.map((c) => [c.session, c]));
      // Only a server that has restarted and forgotten this tab finds a different number here.
      waiting = waiting.filter((w) => w.n > message.yourLast).map((w, i) => ({ ...w, n: message.yourLast + 1 + i }));
      lastN = message.yourLast + waiting.length;
      waiting.forEach(sendAct);
      if (myCursor) say({ type: "cursor", ...myCursor });
      return show();
    }
    if (!from.welcomed) return;
    switch (message.type) {
      case "happened": {
        if (message.seq <= seq) return;
        if (message.seq > seq + 1 && !carryOnAfterGap(message.seq, "happened")) return;
        if (message.seq === seq + 1) retrying = false;
        seq = message.seq;
        confirmed = apply(confirmed!, message.action);
        if (message.by?.client === client) waiting = waiting.filter((w) => w.n !== message.by!.n);
        return show();
      }
      case "refused":
        waiting = waiting.filter((w) => w.n !== message.n);
        return show();
      case "cursor":
        cursors.set(message.session, { session: message.session, name: message.name, at: message.at, holding: message.holding });
        return onChange();
      case "gone":
        cursors.delete(message.session);
        return onChange();
      case "pong":
        if (message.seq <= seq) retrying = false;
        else if (carryOnAfterGap(message.seq, "pong")) seq = message.seq;
    }
  }

  /** The first gap gets a fresh connection, and with it the whole table. When that didn't help, true: report it, and play on. */
  function carryOnAfterGap(got: number, noticedBy: Missed["noticedBy"]): boolean {
    const gap: Missed = { expected: seq + 1, got, retried: retrying, noticedBy };
    onGap(gap);
    if (retrying) {
      say({ type: "missed", missed: gap });
      return true;
    }
    retrying = true;
    missed = gap;
    hangUp();
    dial();
    return false;
  }

  /** A quiet line is a dead one: nothing it was asked has been answered. */
  function checkTheLine() {
    if (!line) return;
    const now = Date.now();
    const unanswered = line.welcomed ? waiting.some((w) => now - w.sentAt >= ANSWER_WITHIN_MS) : now - line.dialedAt >= ANSWER_WITHIN_MS;
    if (unanswered || now - line.heardAt >= PING_EVERY_MS + ANSWER_WITHIN_MS) {
      hangUp();
      return dialSoon();
    }
    if (line.welcomed && now - line.pingedAt >= PING_EVERY_MS) {
      line.pingedAt = now;
      say({ type: "ping" });
      // A hand the table heard wrong is right again after this.
      if (myCursor) say({ type: "cursor", ...myCursor });
    }
  }

  function close() {
    over = true;
    clearTimeout(redial);
    clearInterval(checking);
    hangUp();
  }

  function act(actions: readonly PlayerAction[]) {
    for (const action of actions) {
      const mine: Waiting = { n: ++lastN, action, traceparent: traceparent(), sentAt: 0 };
      waiting.push(mine);
      if (line?.welcomed) sendAct(mine);
    }
    show();
  }

  const heldBy = (cardId: string) => shown && handWith(shown, [...cursors.values()], cardId);

  function letGo(pointer: Point): DropOutcome {
    if (!shown) return "not loaded";
    if (seatId === undefined) return "watching";
    const holding = myCursor?.holding;
    if (!holding) return "lost the connection";
    const card = heldCard(shown, holding);
    if (!card) return "nothing to act on";
    if (heldBy(holding.card)) return "in another hand";
    act(whatADropMeans(shown, [{ card, to: centreOf(pointer, holding) }], pointer));
    return "done";
  }

  function choose(seen: Card, action: PlayerAction): ActOutcome {
    if (!shown) return "not loaded";
    if (seatId === undefined) return "watching";
    if (!heldCard(shown, { card: seen.instanceId, arrival: seen.arrival, from: seen.at })) return "nothing to act on";
    if (heldBy(seen.instanceId)) return "in another hand";
    if (whyNothingChanges(shown, action) !== undefined) return "no change";
    act([action]);
    return "done";
  }

  function pointAt(at: Point, holding?: Holding) {
    myCursor = { at, holding: line?.welcomed ? holding : undefined };
    if (line?.welcomed) say({ type: "cursor", ...myCursor });
  }

  const checking = setInterval(checkTheLine, CHECK_EVERY_MS);
  dial();

  return {
    table: () => shown,
    cursors: () => [...cursors.values()],
    heldBy,
    holding: () => myCursor?.holding,
    drop(pointer) {
      const outcome = letGo(pointer);
      // After the acts: before it, the others would see the card jump back to where it was.
      pointAt(pointer);
      return outcome;
    },
    click: (pressed) => choose(pressed, whatAClickMeans(pressed)),
    choose,
    pointAt,
    isConnected: () => !!line?.welcomed,
    mustReload: () => outOfDate,
    waiting: () => waiting.length,
    close,
  };
}
