import { PRINTED } from "../../support/aCard";
import type { Envelope } from "../../../src/server/contractValidation";
import type { SpineGateway } from "../../../src/server/sharedTabletop/spineOutbox";
import { startSharedTabletop, type SharedTabletop } from "../../../src/server/sharedTabletop/tableServer";
import type { Reports } from "../../../src/server/sharedTabletop/reports";
import { startSharedTabletopClient, type ActOutcome, type SharedTabletopClient } from "../../../src/client/sharedTabletop/tableClient";
import { menuItems, type MenuItem } from "../../../src/client/sharedTabletop/menuItems";
import { type ArrivingCard, type Card, type Point, type Table, type Zone } from "../../../src/shared/sharedTabletop/table";
import { heldCard, type Holding, type Missed } from "../../../src/shared/sharedTabletop/protocol";
import { CARD_H, CARD_W } from "../../../src/server/cardLayout";
import { tamperWithTheWire, type Tampering } from "../evilServers";
import type { HarnessTable } from "../harnessTable";
import { startNetwork, type Connection, type Frame } from "../network";
import { startRecordingSpine, type SpineMood } from "../recordingSpine";
import { FRAME_MS } from "../simulatedTime";
import type { Simulation } from "../simulation";
import { startSyncInvariants } from "../syncInvariants";
import { PLAYERS, SEATED } from "../tableCommands";
import type { PlayerAction, PlayerOutcome, ServerAction, ServerOutcome, TableFaces } from "../tableFaces";
import { commanderInstanceId, instanceId, seatId } from "../tableSetting";
import { differingEntities, type TableState } from "../tableState";
import { handsShown, startHandsOracle } from "./hands";
import { startSharedTabletopModel, type SharedTabletopModel } from "./sharedTabletopModel";

/** The contracts want UUIDs; the harness says "s0c1". */
const UUID = "00000000-0000-4000-8000-";
export function uuidOf(name: string): string {
  const [, seat, nth] = /^s(\d)(?:c(\d+)|cmd)$/.exec(name) ?? [];
  if (seat === undefined) throw new Error(`no card is named ${name}`);
  return `${UUID}${seat}${(nth ?? "999").padStart(11, "0")}`;
}
export function nameOf(uuid: string): string {
  const seat = Number(uuid[UUID.length]);
  const nth = Number(uuid.slice(UUID.length + 1));
  return nth === 999 ? commanderInstanceId(seat) : instanceId(seat, nth);
}

export const zoneName = ({ kind, seatId }: Pick<Zone, "kind" | "seatId">) => (seatId === null ? kind : `${kind} of ${seatId}`);

export function projectTable(table: Table): TableState {
  const project = (c: Card, zone: string | null) => [
    nameOf(c.instanceId),
    { owner: c.owner, definition: c.cardDefinitionId, x: c.at.x - CARD_W / 2, y: c.at.y - CARD_H / 2, zone, tapped: c.tapped, face: c.face, faceDown: c.faceDown, counters: [], notes: [] },
  ];
  return {
    cards: Object.fromEntries([
      ...[...table.cards.values()].map((c) => project(c, c.zone && zoneName(c.zone))),
      ...[...table.departing.values()].map((c) => project(c, `on its way into the library of ${c.owner}`)),
    ]),
    zones: Object.fromEntries(table.zones.map((z) => [zoneName(z), { x: z.x, y: z.y, w: z.w, h: z.h }])),
    counters: {},
    lifeCounters: {},
    shapes: {},
  };
}

export type SharedTabletopSpineMood = SpineMood | "refuses";

/** What a broken shared tabletop server does wrong. Called once per table. */
export type Evil = () => Tampering & { spine?(gateway: SpineGateway): SpineGateway };

export interface SimulatedSharedTabletop extends HarnessTable {
  readonly tabletop: SharedTabletop;
  readonly model: SharedTabletopModel;
  readonly spine: { mood: SharedTabletopSpineMood; latencyMs: number };
  /** Every event that reached the Spine, once each, refused ones too. */
  reachedTheSpine(): Array<Envelope<any>>;
  client(name: string): SharedTabletopClient;
  join(name: string, as?: { seatId?: string }): void;
  /** A drag, held open. `grip` runs from the pointer to the card's centre. */
  pickUp(name: string, card: string, grip: Point): PlayerOutcome;
  carry(name: string, step: Point): void;
  dropHeld(name: string): PlayerOutcome;
  /** The pointer goes down on a card, and for now stays still. */
  press(name: string, card: string): PlayerOutcome;
  /** It comes up again: a click, on the card as it was at the press. */
  release(name: string): PlayerOutcome;
  /** Escape, say: the card goes back. */
  letGo(name: string): void;
  /** What the server reported. */
  reports(level: "error" | "warn" | "info"): Array<{ message: string; attributes: Record<string, unknown> }>;
  /** The gaps players' tabs saw. */
  gaps(): Missed[];
}

/** A hand that moves a card in one go holds it near a corner, so the pointer and the card's middle can be in different zones. */
const GRIP: Point = { x: 60, y: -90 };

/** Steps with nothing in flight before Quiesce calls the table idle. */
const QUIET_STEPS = 6;
const QUIESCE_LIMIT_MS = 60_000;

interface Player {
  client: SharedTabletopClient;
  clientId: string;
  as?: { seatId?: string };
  connection?: Connection;
  /** The client's own handler, for a network that goes away. */
  dropped?(): void;
  away: boolean;
  pointing: boolean;
  /** How many actions this page load has made. */
  acted: number;
  hand?: { holding: Holding; pointer: Point };
  pressed?: Card;
  wrote: Set<() => void>;
  unwatch(): void;
}

const seatOf = (name: string) => {
  const seat = (SEATED as readonly string[]).indexOf(name);
  return seat < 0 ? undefined : seatId(seat);
};

/** Each player's card0 has two printed sides. So has card1, and it comes face down with its back up. The rest have one. */
export function arrivingCard(name: string): ArrivingCard {
  const [, seat, nth] = /^s(\d)(?:c(\d+)|cmd)$/.exec(name)!;
  const twoFaced = nth === "0" || nth === "1";
  const comesFaceDown = nth === "1";
  return { instanceId: uuidOf(name), cardDefinitionId: uuidOf(name), cardSource: "scryfall", owner: seatId(Number(seat)), gameCardIndex: nth === undefined ? null : Number(nth), ...PRINTED, face: comesFaceDown ? "back" : "front", faceDown: comesFaceDown, backImageUrl: twoFaced ? "https://example.com/back.jpg" : null };
}

export function startSimulatedSharedTabletop(sim: Simulation, { frameLog, evil }: { frameLog?: Frame[]; evil?: Evil } = {}): SimulatedSharedTabletop {
  const notes: string[] = [];
  const counts: Record<string, number> = {};
  const reported: Array<{ level: string; message: string; attributes: Record<string, unknown> }> = [];
  const gaps: Missed[] = [];
  const players = new Map<string, Player>();
  const now = () => `${sim.time.now() - sim.startedAt}ms`;
  const note = (line: string) => void notes.push(`${now()} ${line}`);
  const count = (what: string) => void (counts[what] = (counts[what] ?? 0) + 1);
  let ids = 0;
  const newId = () => `${UUID.replace("8000", "9000")}${String(++ids * 1000 + Math.floor(Math.random() * 1000)).padStart(12, "0")}`;

  const report = (level: string) => (message: string, attributes: object = {}) => {
    reported.push({ level, message, attributes: attributes as Record<string, unknown> });
    count(`${level}: ${message}`);
  };
  const reports: Reports = { info: report("info"), warn: report("warn"), error: report("error") };

  const spine: SimulatedSharedTabletop["spine"] = { mood: "listening", latencyMs: 0 };
  const recording = startRecordingSpine();
  const reached: Array<Envelope<any>> = [];
  const nthReturn = ({ id }: Envelope<any>) => reached.filter((e) => e.name === "card.returned").findIndex((e) => e.id === id);
  const gateway: SpineGateway = {
    tell(envelope, answered) {
      setTimeout(() => {
        const { mood } = spine;
        if (mood === "down") return answered({ kind: "unreachable", reason: "network_error" });
        const isNew = !reached.some((e) => e.id === envelope.id);
        if (isNew) reached.push(envelope);
        if (mood === "refuses" && isNew) {
          model.spineRefuses(nthReturn(envelope));
          count("the Spine refuses");
          return answered({ kind: "refused", status: 422, body: "no" });
        }
        const { status, body } = recording.receive(envelope, undefined);
        if (mood === "answers get lost") return;
        if (status >= 400) return answered({ kind: "refused", status, body: JSON.stringify(body) });
        model.spineHeard(nthReturn(envelope));
        answered({ kind: "heard" });
      }, spine.latencyMs);
    },
  };

  const tricks = evil?.();
  const tabletop = startSharedTabletop({
    slug: "simulated-table",
    spine: tricks?.spine?.(gateway) ?? gateway,
    reports,
    newId,
    onSessionRemoved({ sessionId, numSessionsRemaining }) {
      model.sessionEnded(sessionId);
      invariants.sessionRemoved(sessionId, numSessionsRemaining);
    },
  });
  const model = startSharedTabletopModel(tabletop.table, (seat) => SEATED.find((n) => seatOf(n) === seat), (card) => {
    const { face, faceDown, backImageUrl } = arrivingCard(nameOf(card));
    return { face, faceDown, hasPrintedBack: backImageUrl !== null };
  });

  /** The last thing that happened, as each player's tab has heard. A reload starts over, without the actions the server never heard. */
  const heard = new Map<string, number>();
  /** The last of their own actions each player's tab has heard an answer to. */
  const answered = new Map<string, number>();
  /**
   * Someone else's action, a refusal (the player's own card goes back), or a welcome after something the tab hadn't heard of: that
   * happened, or a refusal that got lost. A welcome's `yourLast` covers it, and `seq` doesn't.
   */
  const isNews = (text: string, player: string) => {
    const m = JSON.parse(text);
    const isMine = m.by?.client === players.get(player)?.clientId;
    const unanswered = m.type === "welcome" && m.yourLast > (answered.get(player) ?? 0);
    const answers = m.type === "welcome" ? m.yourLast : m.type === "refused" ? m.n : m.type === "happened" && isMine ? m.by.n : 0;
    answered.set(player, Math.max(answered.get(player) ?? 0, answers));
    if (m.type === "refused") return true;
    if (m.type !== "welcome" && m.type !== "happened") return false;
    const before = heard.get(player) ?? -1;
    heard.set(player, Math.max(before, m.seq));
    return m.type === "welcome" ? m.seq > before || unanswered : !isMine;
  };
  const sync = startSyncInvariants(now, isNews);
  const hands = startHandsOracle(now);
  const invariants: typeof sync = { ...sync, violations: () => [...sync.violations(), ...hands.violations()] };
  const connect = tricks ? tamperWithTheWire(tabletop.connect as never, tricks) : tabletop.connect;
  const network = startNetwork(
    {
      connect(socket) {
        const id = connect(socket as never);
        invariants.sessionConnected(id);
        return id;
      },
    },
    {
      random: sim.choose,
      now: () => sim.time.now(),
      frameLog,
      observer: {
        serverReceives: (c, text) => model.observer.serverReceives?.(c, text),
        serverReceived(c, text) {
          model.observer.serverReceived?.(c, text);
          invariants.observer.serverReceived?.(c, text);
        },
        clientReceived(c, text) {
          model.observer.clientReceived?.(c, text);
          invariants.observer.clientReceived?.(c, text);
          hands.heard(c.client, player(c.client).client, text);
        },
      },
    }
  );

  let delivered = 0;
  sim.time.afterEachStep(() => {
    delivered += network.deliverDue();
    invariants.observeTabs();
  });

  const player = (name: string) => {
    const p = players.get(name);
    if (!p) throw new Error(`no player ${name}`);
    return p;
  };

  function join(name: string, as?: { seatId?: string }) {
    const me = { away: false, pointing: false, acted: 0, wrote: new Set(), as } as unknown as Player;
    players.set(name, me);
    heard.delete(name);
    answered.delete(name);
    const seat = as ? as.seatId : seatOf(name);
    me.client = startSharedTabletopClient({
      seatId: seat,
      visitorName: seat === undefined ? name : undefined,
      newId: () => (me.clientId = newId()),
      onChange: () => emptyAHandThatLostItsCard(name, me),
      onGap: (missed) => {
        gaps.push(missed);
        note(`${name}'s tab sees a gap: expected ${missed.expected}, got ${missed.got}${missed.retried ? ", after a retry" : ""}`);
        count(missed.retried ? "gap after a retry" : "gap");
      },
      network: {
        dial(handlers) {
          if (me.away) {
            const refused = setTimeout(() => handlers.closed(), 0);
            return { send() {}, hangUp: () => clearTimeout(refused) };
          }
          const connection = network.dial(name, `${name}-tab`, handlers);
          me.connection = connection;
          me.dropped = () => handlers.closed();
          return connection;
        },
      },
    });
    me.unwatch = invariants.watchTab(name, {
      view() {
        const table = me.client.table()!;
        return { pieces: [table], table: () => projectTable(table) };
      },
      cursors: () => me.client.cursors().map((c) => c.name),
      onUserWrite(wrote) {
        me.wrote.add(wrote);
        return () => me.wrote.delete(wrote);
      },
      showsNewsAtOnce: true,
      connected: () => me.client.isConnected(),
      reachable: () => !network.isPartitioned(name),
      sessionId: () => network.sessionOf(me.connection?.id) ?? "",
      loaded: () => me.client.table() !== undefined,
      sharesCursor: () => me.pointing,
    });
  }

  function playerActs(name: string, action: PlayerAction): PlayerOutcome {
    const p = player(name);
    if (action.kind === "move cursor") {
      p.pointing = true;
      p.client.pointAt(action.at);
      return "done";
    }
    if (action.kind === "tap") {
      const pressed = press(name, action.card);
      return pressed === "done" ? release(name) : pressed;
    }
    if (action.kind === "transform" || action.kind === "turn over") return choose(p, action.card, action.kind);
    if (action.kind !== "move card" && action.kind !== "move card to zone") return "nothing to act on";
    const table = p.client.table();
    const card = table?.cards.get(uuidOf(action.card));
    if (!table) return "not loaded";
    if (!card) return "nothing to act on";
    const zone = action.kind === "move card to zone" ? table.zones.find((z) => zoneName(z) === action.zone) : undefined;
    if (action.kind === "move card to zone" && !zone) return "nothing to act on";
    const picked = pickUp(name, action.card, GRIP);
    if (picked !== "done") return picked;
    const { pointer } = p.hand!;
    if (zone) carry(name, { x: zone.x + zone.w / 2 - pointer.x, y: zone.y + zone.h / 2 - pointer.y });
    else if (action.kind === "move card") carry(name, action.path.reduce((a, b) => ({ x: a.x + b.x, y: a.y + b.y })));
    return dropHeld(name);
  }

  function asItTurnedOut(p: Player, outcome: ActOutcome): PlayerOutcome {
    if (outcome === "done") acted(p);
    if (outcome === "in another hand") count("stopped at the tab: in another hand");
    return outcome === "no change" || outcome === "in another hand" || outcome === "lost the connection" ? "nothing to act on" : outcome;
  }

  function acted(p: Player) {
    p.acted++;
    for (const wrote of p.wrote) wrote();
  }

  function choose(p: Player, cardName: string, item: MenuItem["id"]): PlayerOutcome {
    const table = p.client.table();
    if (!table) return "not loaded";
    const card = table.cards.get(uuidOf(cardName));
    const chosen = card && menuItems(card).find(({ id }) => id === item);
    if (!chosen) return "nothing to act on";
    return asItTurnedOut(p, p.client.choose(card, chosen.action));
  }

  function press(name: string, cardName: string): PlayerOutcome {
    const p = player(name);
    const table = p.client.table();
    if (!table) return "not loaded";
    p.pressed = table.cards.get(uuidOf(cardName));
    return p.pressed ? "done" : "nothing to act on";
  }

  function release(name: string): PlayerOutcome {
    const p = player(name);
    const { pressed } = p;
    p.pressed = undefined;
    if (!pressed) return "nothing to act on";
    const outcome = p.client.click(pressed);
    count(`click: ${outcome}`);
    return asItTurnedOut(p, outcome);
  }

  let holdsSoFar = 0;
  function pickUp(name: string, cardName: string, grip: Point): PlayerOutcome {
    const p = player(name);
    // No two holds have the same grip. A power of two keeps the sums exact.
    const grab = { x: grip.x + ++holdsSoFar / 1024, y: grip.y };
    const table = p.client.table();
    if (!table) return "not loaded";
    const card = table.cards.get(uuidOf(cardName));
    if (!card) return "nothing to act on";
    if (p.client.heldBy(card.instanceId)) {
      count("pick up: in another hand");
      return "nothing to act on";
    }
    p.hand = { holding: { card: card.instanceId, arrival: card.arrival, from: card.at, grab }, pointer: { x: card.at.x - grab.x, y: card.at.y - grab.y } };
    carry(name, { x: 0, y: 0 });
    if (p.client.holding()) return "done";
    p.hand = undefined;
    count("pick up: no connection");
    return "nothing to act on";
  }

  function carry(name: string, step: Point) {
    const p = player(name);
    if (!p.hand) return;
    const { holding, pointer } = p.hand;
    p.hand = { holding, pointer: { x: pointer.x + step.x, y: pointer.y + step.y } };
    p.pointing = true;
    p.client.pointAt(p.hand.pointer, holding);
  }

  /** As the page does: another hand has the card, or it moved, or it left, or the connection did. */
  function emptyAHandThatLostItsCard(name: string, p: Player) {
    const table = p.client?.table();
    if (!table) return;
    const another = (card: string) => p.client.heldBy(card) !== undefined;
    if (p.pressed && another(p.pressed.instanceId)) p.pressed = undefined;
    if (!p.hand) return;
    const { holding } = p.hand;
    const why = !p.client.holding() ? "the connection is gone" : !heldCard(table, holding) ? "the card moved or left" : another(holding.card) ? "another has the card" : undefined;
    if (!why) return;
    count(`a hand empties: ${why}`);
    letGo(name);
  }

  function dropHeld(name: string): PlayerOutcome {
    const p = player(name);
    if (!p.hand) return "nothing to act on";
    const { holding, pointer } = p.hand;
    p.hand = undefined;
    const outcome = asItTurnedOut(p, p.client.drop(pointer));
    if (outcome === "done") hands.dropped(p.clientId, p.acted, holding.grab);
    return outcome;
  }

  function letGo(name: string) {
    const p = player(name);
    if (p.hand) p.client.pointAt(p.hand.pointer);
    p.hand = p.pressed = undefined;
  }

  function serverActs(action: ServerAction): ServerOutcome {
    if (action.kind === "card arrives") {
      const card = arrivingCard(instanceId(action.seat, action.n));
      if (tabletop.cardArrives(card) !== "landed") return "nothing to act on";
      model.cardArrived(card.instanceId);
    } else {
      const wasHere = tabletop.cardTakenBack(uuidOf(action.card));
      // The Shuffler has it now, even when a player's return got it off the table first.
      model.cardTakenBack(uuidOf(action.card));
      if (!wasHere) return "nothing to act on";
    }
    return "landed";
  }

  const faces: TableFaces = {
    player: { act: playerActs, table: (name) => projectTable(player(name).client.table()!) },
    server: { act: async (action) => serverActs(action), table: () => projectTable(tabletop.table()) },
  };

  const expectedOnline = (name: string) => !player(name).away && !player(name).client.mustReload() && !network.isPartitioned(name);

  function quiesce(): boolean {
    let quiet = 0;
    // The Spine hears one event at a time, so a long line of them at a slow Spine takes longer.
    let longestLine = 0;
    for (let elapsed = 0; elapsed < QUIESCE_LIMIT_MS + longestLine * spine.latencyMs; elapsed += FRAME_MS) {
      longestLine = Math.max(longestLine, tabletop.untold());
      delivered = 0;
      sim.time.advance(FRAME_MS);
      const busy = [...players].some(([name, p]) => expectedOnline(name) && (!p.client.isConnected() || p.client.waiting() > 0));
      const telling = tabletop.untold() > 0 && (spine.mood === "listening" || spine.mood === "refuses");
      quiet = delivered === 0 && network.deliverable() === 0 && !network.isAnyoneFooled() && !busy && !telling ? quiet + 1 : 0;
      if (quiet >= QUIET_STEPS) return true;
    }
    return false;
  }

  return {
    seed: sim.seed,
    tabletop,
    faces,
    network,
    model,
    invariants,
    spine,
    reachedTheSpine: () => [...reached],
    client: (name) => player(name).client,
    join,
    pickUp,
    carry,
    dropHeld,
    press,
    release,
    letGo,
    reports: (level) => reported.filter((r) => r.level === level),
    gaps: () => [...gaps],
    note,
    notes: () => [...notes],
    count,
    counts: () => ({ ...counts }),
    clientKind: () => "shared-tabletop",
    goAway(name, closeLateBy) {
      const p = player(name);
      p.away = true;
      p.connection?.hangUp(closeLateBy);
      p.dropped?.();
    },
    comeBack(name) {
      player(name).away = false;
    },
    reload(name) {
      const p = player(name);
      p.unwatch();
      p.client.close();
      join(name, p.as);
    },
    advance: (ms) => sim.time.advance(ms),
    quiesce,
    divergence() {
      const server = projectTable(tabletop.table());
      return [...players].flatMap(([name, p]) => {
        const shown = p.client.table();
        if (!expectedOnline(name) || !p.client.isConnected() || !shown) return [];
        const entities = differingEntities(server, projectTable(shown));
        const onTop = (t: Table) => [...t.cards.keys()].join();
        if (onTop(shown) !== onTop(tabletop.table())) entities.push("which card lies on top");
        const [shows, should] = [handsShown(p.client), model.hands(name)].map((hands) => hands.sort().join("; ") || "no one holds a card");
        if (shown.spineIsBehind !== tabletop.table().spineIsBehind) entities.push(`whether the Spine is behind (the server: ${tabletop.table().spineIsBehind})`);
        if (shows !== should) entities.push(`who holds what (it shows: ${shows}; it should show: ${should})`);
        return entities.length ? [`${name} differs from the server on ${entities.join(", ")}`] : [];
      });
    },
    crashed: () => [],
    rejected: () => [...players].filter(([, p]) => p.client.mustReload()).map(([name]) => `${name}: reload the page`),
    stranded: () => [...players].filter(([name, p]) => expectedOnline(name) && !p.client.isConnected()).map(([name]) => name),
    logged: () => reported.filter((r) => r.level === "error").map((r) => r.message),
    end() {
      for (const p of players.values()) {
        p.unwatch();
        p.client.close();
      }
    },
  };
}

/** Two seated players and a visitor, their first cards on the Stack, and a commander each. */
export async function aSharedTabletopGame(table: SimulatedSharedTabletop) {
  SEATED.forEach((playerName, seatIndex) => table.tabletop.seatJoins({ seatId: seatId(seatIndex), seatIndex, playerName }));
  for (const n of PLAYERS) table.join(n);
  table.quiesce();
  for (let seat = 0; seat < SEATED.length; seat++) {
    for (let n = 0; n < 2; n++) await table.faces.server.act({ kind: "card arrives", seat, n });
    const commander = arrivingCard(commanderInstanceId(seat));
    table.tabletop.cardArrives(commander);
    table.model.cardArrived(commander.instanceId);
  }
  table.quiesce();
}
