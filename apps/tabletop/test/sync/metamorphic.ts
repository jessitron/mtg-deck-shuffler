import { isDeepStrictEqual } from "node:util";
import fc from "fast-check";
import { cardShapeId } from "../../src/shared/mtgCardShape";
import type { Direction } from "./network";
import { startSimulatedTable, type SimulatedTable } from "./simulatedTable";
import type { Batching } from "./simulatedTime";
import { startSimulation } from "./simulation";
import type { PlayerAction, ServerAction } from "./tableFaces";
import { describePlayerAction, failOnViolations, PLAYERS, settleAndCheck, tail, type Name } from "./tableCommands";
import { imageShapeId, tldrawFaces } from "./tldrawFaces";
import { cardPlayed, instanceId, setTheTable } from "./tableSetting";
import { differingEntities, type TableState } from "./tableState";

/**
 * Metamorphic relations: change how a game reaches the server in a way that shouldn't change
 * where it ends, and compare the server's final tables.
 *
 * Every card and image has one owner, and only its owner acts on it: ann on seat 0's cards, bo
 * on seat 1's, each player on their own images, the server on seat 2's cards (they arrive and
 * go back to their library). With no two actors on one thing, delivery order can't change the
 * final table: only each owner's own order matters, and ws keeps that. So one list of actions,
 * played two ways, must end at the same table: under different latencies and seeds, with a
 * disconnect and reconnect inserted, with a frame duplicated, or with every name renamed by a
 * bijection (the final table renamed the same way).
 *
 * Seat 2 belongs to the server because a card lands on the Stack stepped along by how many of
 * its owner's cards already sit there: a player moving cards of the same seat would make the
 * landing spot depend on timing.
 */

/** The seat whose cards only the server acts on. Nobody sits there. */
export const SERVER_SEAT = 2;
const SEATS = 3;
const CARDS_PER_SEAT = 3;

/** The seat each card-playing player owns. cy watches, and plays with images. */
const OWN_SEAT: Partial<Record<Name, number>> = { ann: 0, bo: 1 };
const IMAGES_EACH = 2;

/** Maps a card's or image's name to the name it goes by in one run. A bijection. */
export type Naming = (name: string) => string;
export const plainNames: Naming = (name) => name;
/** Reversed, so names that sorted first sort last. The server's cards keep their names: the server face names them by seat and number. */
export const renamedNames: Naming = (name) => (isServerCard(name) ? name : `${[...name].reverse().join("")}-renamed`);

const isServerCard = (name: string) => name.startsWith(`s${SERVER_SEAT}c`);

export type PlayOp = { kind: "player"; player: Name; action: PlayerAction } | { kind: "server"; action: ServerAction } | { kind: "advance"; ms: number };

export type Fault =
  | { kind: "disconnect"; player: Name; closeLateBy: number; awayMs: number; newSession: boolean }
  | { kind: "duplicate"; player: Name; direction: Direction };

export interface Playing {
  seed: number;
  batching: Batching;
  naming: Naming;
  /** Per player: latency and jitter, in ms. */
  links?: Partial<Record<Name, [number, number]>>;
  /** A fault inserted before the op at `at` (at the end when `at` is the op count). */
  fault?: { at: number; fault: Fault };
}

export interface Played {
  table: TableState;
  /** Entities, by plain name, where tldraw lost a change set back offline: the relations set them aside. */
  pinned: string[];
  trace: string;
}

function named(action: PlayerAction, naming: Naming): PlayerAction {
  if ("card" in action) return { ...action, card: naming(action.card) };
  if ("image" in action) return { ...action, image: naming(action.image) };
  return action;
}

/**
 * Three seats, and the players' opening cards under the run's names. Only a card's instance id,
 * and the shape id made from it, take the name: what the card is comes from its slot number.
 */
async function setTheTableFor(table: SimulatedTable, naming: Naming) {
  for (const n of PLAYERS) table.join(n);
  table.quiesce();
  await table.writeOnServer(setTheTable(SEATS));
  for (const seat of Object.values(OWN_SEAT))
    for (let n = 0; n < CARDS_PER_SEAT; n++) {
      const write = cardPlayed(table.syncTable.records(), seat, n);
      if (write.kind !== "put") throw new Error("cardPlayed puts");
      const name = naming(instanceId(seat, n));
      const record = write.record as any;
      await table.writeOnServer([{ kind: "put", record: { ...record, id: cardShapeId(name), props: { ...record.props, instanceId: name } } }]);
    }
  table.quiesce();
}

function injectFault(table: SimulatedTable, fault: Fault) {
  if (fault.kind === "duplicate") {
    table.note(`duplicate a ${fault.direction} frame of ${fault.player}`);
    if (!table.network.duplicateFrame(fault.player, fault.direction)) table.note("  (no frame in flight)");
    return;
  }
  table.note(`${fault.player} goes away${fault.closeLateBy ? `, the server hears ${fault.closeLateBy}ms late` : ""}, for ${fault.awayMs}ms${fault.newSession ? ", and comes back as a new session" : ""}`);
  table.goAway(fault.player, fault.closeLateBy);
  table.advance(fault.awayMs);
  table.comeBack(fault.player, fault.newSession);
}

/** The entity a player action is about, by plain name, and the tldraw record behind it under the run's names. */
function target(action: PlayerAction, naming: Naming): { entity: string; record: string } | undefined {
  if ("card" in action) return { entity: `card ${action.card}`, record: cardShapeId(naming(action.card)) };
  if ("image" in action) return { entity: `shape ${imageShapeId(action.image)}`, record: imageShapeId(naming(action.image)) };
  return undefined;
}

interface SquashedDiff {
  added: Record<string, unknown>;
  /** From, to. A field set back to where it started drops out of the diff; a whole record set back stays, from equal to to. */
  updated: Record<string, [any, any]>;
  removed: Record<string, unknown>;
}

/**
 * What a tab's unacknowledged changes still change on a record: "added", "removed", or the
 * fields that differ. tldraw's client keeps those changes as one squashed diff, and replays it
 * field by field on reconnect. Offline, setting a field back to where the diff started drops the
 * field, and nothing sends it: the server's copy of the first change wins, for that field
 * (tldrawSyncQuirks.test.ts, "tldraw loses a revert made offline"). Reads tldraw's sync client.
 */
function stillChanging(table: SimulatedTable, player: Name, record: string): Set<string> {
  const { added, updated, removed } = (table.client(player).sync as unknown as { speculativeChanges: SquashedDiff }).speculativeChanges;
  if (record in added) return new Set(["added"]);
  if (record in removed) return new Set(["removed"]);
  if (!(record in updated)) return new Set();
  const [from, to] = updated[record];
  return differingFields(from, to);
}

function differingFields(from: any, to: any): Set<string> {
  const differ = (a: any, b: any, prefix = "") => Object.keys({ ...a, ...b }).filter((k) => !isDeepStrictEqual(a?.[k], b?.[k])).map((k) => prefix + k);
  return new Set([...differ(from, to).filter((k) => k !== "props"), ...differ(from.props, to.props, "props.")]);
}

/**
 * The records a tab has sent a change to, unacknowledged, and set back since: when the
 * connection drops now, the server keeps the change and never hears of the setting back.
 */
function setBackSinceSent(table: SimulatedTable, player: Name): string[] {
  const { sync, store } = table.client(player);
  const { pendingPushRequests, speculativeChanges } = sync as unknown as { pendingPushRequests: Array<{ diff?: Record<string, any[]> }>; speculativeChanges: SquashedDiff };
  return pendingPushRequests
    .flatMap((push) => Object.entries(push.diff ?? {}))
    .filter(([record, [op, change]]) => {
      const now = store.get(record as never);
      if (op === "remove") return now !== undefined;
      if (now === undefined) return true;
      const from = speculativeChanges.updated[record]?.[0];
      if (op !== "patch" || !from) return false;
      const sent = Object.keys(change).flatMap((k) => (k === "props" ? Object.keys(change.props[1]).map((p) => `props.${p}`) : [k]));
      const still = differingFields(from, now);
      return sent.some((field) => !still.has(field));
    })
    .map(([record]) => record);
}

/** Calls back when a tab gives up on its connection, before it forgets what it had sent. */
function beforeEachReset(table: SimulatedTable, player: Name, callback: () => void) {
  const sync = table.client(player).sync as any;
  const reset = sync.resetConnection;
  sync.resetConnection = (...args: unknown[]) => {
    callback();
    return reset.apply(sync, args);
  };
}

export const describeOp = (op: PlayOp) =>
  op.kind === "advance"
    ? `advance ${op.ms}ms`
    : op.kind === "player"
      ? `${op.player} ${describePlayerAction(op.action)}`
      : op.action.kind === "card arrives"
        ? `seat ${SERVER_SEAT}'s card${op.action.n} lands on the Stack`
        : `${op.action.card} goes back to its library`;

/** Plays the ops through the faces, settles, holds the table to O1, O2 and O5, and returns the server's table. */
export async function play(ops: PlayOp[], { seed, batching, naming, links = {}, fault }: Playing): Promise<Played> {
  const sim = startSimulation({ seed, batching });
  const table = startSimulatedTable(sim, { maxMessageChars: 4_096 });
  try {
    await setTheTableFor(table, naming);
    for (const [n, [ms, jitter]] of Object.entries(links) as Array<[Name, [number, number]]>) table.network.setLatency(n, ms, jitter);
    const faces = tldrawFaces(table);
    const pinned = new Set<string>();
    const entities = new Map(NAMES.map((n) => [n.includes("-img") ? imageShapeId(naming(n)) : cardShapeId(naming(n)), n.includes("-img") ? `shape ${imageShapeId(n)}` : `card ${n}`] as [string, string]));
    for (const n of PLAYERS)
      beforeEachReset(table, n, () => {
        for (const entity of setBackSinceSent(table, n).map((record) => entities.get(record))) {
          if (!entity || pinned.has(entity)) continue;
          pinned.add(entity);
          table.note(`  (${n}'s connection drops before the server's word on ${entity}, set back since: tldraw won't send that again. Pinned.)`);
        }
      });
    for (let i = 0; i <= ops.length; i++) {
      if (fault?.at === i) injectFault(table, fault.fault);
      const op = ops[i];
      if (!op) continue;
      table.note(describeOp(op));
      if (op.kind === "advance") table.advance(op.ms);
      else if (op.kind === "player") {
        const about = target(op.action, naming);
        const offline = !table.client(op.player).sync.isConnectedToRoom;
        const waiting = about && offline ? stillChanging(table, op.player, about.record) : new Set<string>();
        const outcome = faces.player.act(op.player, named(op.action, naming));
        if (outcome !== "done") table.note(`  (${typeof outcome === "string" ? outcome : `crashed: ${outcome.crashed}`})`);
        const after = about && waiting.size ? stillChanging(table, op.player, about.record) : waiting;
        const setBack = [...waiting].filter((f) => !after.has(f));
        if (about && setBack.length) {
          pinned.add(about.entity);
          table.note(`  (offline, this sets ${setBack.join(", ")} of ${about.entity} back to before ${op.player}'s unacknowledged change: tldraw sends nothing for it. Pinned.)`);
        }
      } else {
        const outcome = await faces.server.act(op.action);
        if (outcome !== "landed") table.note(`  (${outcome})`);
      }
      failOnViolations(table, describeOp(op));
    }
    settleAndCheck(table, { away: new Set(), partitioned: new Set(), holding: new Set() });
    return { table: faces.server.table(), pinned: [...pinned], trace: tail(table) };
  } finally {
    table.end();
    sim.end();
  }
}

/** Every name a run's naming applies to. */
const NAMES: string[] = [
  ...Object.values(OWN_SEAT).flatMap((seat) => Array.from({ length: CARDS_PER_SEAT }, (_, n) => instanceId(seat, n))),
  ...PLAYERS.flatMap((p) => Array.from({ length: IMAGES_EACH }, (_, i) => `${p}-img${i}`)),
];

/** The table with its cards and images called by their plain names. */
export function plainlyNamed(state: TableState, naming: Naming): TableState {
  const cards = new Map(NAMES.map((n) => [naming(n), n]));
  const shapes = new Map(NAMES.map((n) => [imageShapeId(naming(n)) as string, imageShapeId(n) as string]));
  const rekey = <T,>(r: Record<string, T>, map: Map<string, string>) => Object.fromEntries(Object.entries(r).map(([k, v]) => [map.get(k) ?? k, v]));
  return { ...state, cards: rekey(state.cards, cards), shapes: rekey(state.shapes, shapes) };
}

/** The entities two runs' final tables differ on, by plain name. */
export const differences = (first: Played, a: Playing, second: Played, b: Playing) =>
  differingEntities(plainlyNamed(first.table, a.naming), plainlyNamed(second.table, b.naming));

/**
 * Plays the ops both ways. Throws, with both runs' traces, when they end at different tables on
 * anything but pinned entities. Returns the pinned entities they differ on.
 */
export async function bothWaysAlike(ops: PlayOp[], a: Playing, b: Playing): Promise<string[]> {
  const first = await play(ops, a);
  const second = await play(ops, b);
  const pinned = new Set([...first.pinned, ...second.pinned]);
  const differs = differences(first, a, second, b);
  const unpinned = differs.filter((e) => !pinned.has(e));
  if (unpinned.length) throw new Error(`the two runs end at different tables, on ${unpinned.join(", ")}\nfirst run:${first.trace}\nsecond run:${second.trace}`);
  return differs.filter((e) => pinned.has(e));
}

const player = fc.constantFrom(...PLAYERS);
const step = fc.record({ x: fc.integer({ min: -120, max: 120 }), y: fc.integer({ min: -120, max: 120 }) });
const path = fc.array(step, { minLength: 1, maxLength: 8 });
const tablePoint = fc.record({ x: fc.integer({ min: -1400, max: 1400 }), y: fc.integer({ min: -1500, max: 1500 }) });
const zone = fc.oneof(
  fc.constant("stack"),
  fc.tuple(fc.constantFrom("playmat", "graveyard"), fc.integer({ min: 0, max: SEATS - 1 })).map(([z, s]) => `${z} of seat-${s}`)
);

/** What a player can do to what they own. */
function actionsOf(p: Name): fc.Arbitrary<PlayerAction> {
  const seat = OWN_SEAT[p];
  const image = fc.integer({ min: 0, max: IMAGES_EACH - 1 }).map((i) => `${p}-img${i}`);
  const imageActions: fc.Arbitrary<PlayerAction>[] = [
    fc.tuple(image, tablePoint).map(([image, at]): PlayerAction => ({ kind: "paste image", image, at })),
    fc.tuple(image, path).map(([image, path]): PlayerAction => ({ kind: "move image", image, path })),
    fc.tuple(image, fc.constantFrom(0.5, 0.8, 1.25, 2)).map(([image, scale]): PlayerAction => ({ kind: "resize image", image, scale })),
    fc.tuple(image, fc.constantFrom(-90, -30, 15, 45, 90)).map(([image, degrees]): PlayerAction => ({ kind: "rotate image", image, degrees })),
    image.map((image): PlayerAction => ({ kind: "delete image", image })),
    tablePoint.map((at): PlayerAction => ({ kind: "move cursor", at })),
  ];
  if (seat === undefined) return fc.oneof(...imageActions);
  const card = fc.integer({ min: 0, max: CARDS_PER_SEAT - 1 }).map((n) => instanceId(seat, n));
  return fc.oneof(
    fc.tuple(card, path).map(([card, path]): PlayerAction => ({ kind: "move card", card, path })),
    fc.tuple(card, path).map(([card, path]): PlayerAction => ({ kind: "move card", card, path })),
    fc.tuple(card, zone).map(([card, zone]): PlayerAction => ({ kind: "move card to zone", card, zone })),
    card.map((card): PlayerAction => ({ kind: "tap", card })),
    ...imageActions
  );
}

const serverCard = fc.integer({ min: 0, max: CARDS_PER_SEAT - 1 });

export const playOps: fc.Arbitrary<PlayOp[]> = fc.array(
  fc.oneof(
    { weight: 6, arbitrary: player.chain((p) => actionsOf(p).map((action): PlayOp => ({ kind: "player", player: p, action }))) },
    {
      weight: 2,
      arbitrary: fc.oneof(
        serverCard.map((n): PlayOp => ({ kind: "server", action: { kind: "card arrives", seat: SERVER_SEAT, n } })),
        serverCard.map((n): PlayOp => ({ kind: "server", action: { kind: "card returns", card: instanceId(SERVER_SEAT, n) } }))
      ),
    },
    { weight: 3, arbitrary: fc.oneof(fc.constantFrom(0, 16, 33, 50), fc.integer({ min: 0, max: 600 })).map((ms): PlayOp => ({ kind: "advance", ms })) }
  ),
  { minLength: 1, maxLength: 30 }
);

export const links: fc.Arbitrary<Partial<Record<Name, [number, number]>>> = fc.record(
  Object.fromEntries(PLAYERS.map((n) => [n, fc.tuple(fc.integer({ min: 0, max: 300 }), fc.integer({ min: 0, max: 80 }))])) as Record<Name, fc.Arbitrary<[number, number]>>
);

export const disconnect: fc.Arbitrary<Fault> = fc.record({
  kind: fc.constant("disconnect" as const),
  player,
  closeLateBy: fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 8_000 })),
  awayMs: fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 3_000 })),
  newSession: fc.boolean(),
});

export const duplicate: fc.Arbitrary<Fault> = fc.record({
  kind: fc.constant("duplicate" as const),
  player,
  direction: fc.constantFrom<Direction>("client→server", "server→client"),
});
