import fc from "fast-check";
import type { HarnessTable } from "./harnessTable";
import type { Direction } from "./network";
import type { SimulatedTable } from "./simulatedTable";
import type { PlayerAction, Point, ServerAction } from "./tableFaces";
import { SLOTS, type ClientEdit, type ServerEdit } from "./wireOps";

export const PLAYERS = ["ann", "bo", "cy"] as const;
export type Name = (typeof PLAYERS)[number];
/** Who sits where: seat 0 is ann's, seat 1 bo's. cy watches. */
export const SEATED = PLAYERS.slice(0, 2);

/** What the generator needs to know to pick sensible next commands. */
export interface TableSketch {
  away: Set<Name>;
  partitioned: Set<Name>;
  /** Players with the pointer down on a card, mid-drag. */
  holding: Set<Name>;
  /** Players with the pointer down on a card, and still. */
  pressing?: Set<Name>;
}

export interface TableUnderTest {
  table: HarnessTable;
}

export type TableCommand = fc.AsyncCommand<TableSketch, TableUnderTest, true>;

/** Every command ends by holding the server to the reference model (O2) and every tab to O5. */
export function failOnViolations(table: HarnessTable, after: string) {
  table.model.checkTable(after);
  const violations = table.model.violations();
  if (violations.length) throw new Error(`O2 after ${after}:\n  ${violations.join("\n  ")}${tail(table)}`);
  table.invariants.observeTabs();
  const broken = table.invariants.violations();
  if (broken.length) throw new Error(`O5 after ${after}:\n  ${broken.join("\n  ")}${tail(table)}`);
}

export function tail(table: HarnessTable) {
  const logs = table.logged();
  const notes = table.notes();
  return (
    `\nwhat happened (seed ${table.seed}):\n  ${notes.slice(-40).join("\n  ")}` +
    (logs.length ? `\nlogged (last 8 of ${logs.length}):\n  ${logs.slice(-8).join("\n  ")}` : "")
  );
}

const describeEdit = (e: ClientEdit | ServerEdit) =>
  Object.entries(e)
    .map(([k, v]) => (k === "op" ? v : k === "slot" ? `${SLOTS[v as number]}${v}` : `${k}=${JSON.stringify(v)}`))
    .join(" ");

export abstract class Step implements TableCommand {
  check(_m: Readonly<TableSketch>) {
    return true as const;
  }
  async run(m: TableSketch, r: TableUnderTest) {
    r.table.note(this.toString());
    await this.act(m, r.table);
    failOnViolations(r.table, this.toString());
  }
  abstract act(m: TableSketch, table: HarnessTable): void | Promise<void>;
  abstract toString(): string;
}

/**
 * An edit made offline goes to the sync client now, not on the next frame, so it never waits out a
 * connect reply: tldraw loses a put that does (tldrawSyncQuirks.test.ts).
 */
class Edit extends Step {
  constructor(readonly name: Name, readonly edits: ClientEdit[]) { super(); }
  act(_m: TableSketch, t: SimulatedTable) {
    t.edit(this.name, this.edits);
    const { sync, store } = t.client(this.name);
    if (!sync.isConnectedToRoom) store._flushHistory();
  }
  toString() { return `${this.name} edits [${this.edits.map(describeEdit).join("; ")}]`; }
}

/** "s1c0" reads "bo's card0"; "s0cmd", "ann's commander". */
export function describeCard(card: string) {
  const played = /^s(\d+)c(\d+)$/.exec(card);
  if (played) return `${SEATED[Number(played[1])]}'s card${played[2]}`;
  const commander = /^s(\d+)cmd$/.exec(card);
  return commander ? `${SEATED[Number(commander[1])]}'s commander` : card;
}

/** "graveyard of seat-1" reads "bo's graveyard"; "stack", "the Stack". */
function describeZone(zone: string) {
  const seated = /^(\w+) of seat-(\d+)$/.exec(zone);
  if (seated) return `${SEATED[Number(seated[2])]}'s ${seated[1] === "command" ? "command zone" : seated[1]}`;
  return zone === "stack" ? "the Stack" : zone;
}

function describePath(path: Point[]) {
  const s = path.reduce((a, p) => ({ x: a.x + p.x, y: a.y + p.y }), { x: 0, y: 0 });
  return `along ${path.length} point${path.length === 1 ? "" : "s"} to ${s.x >= 0 ? "+" : ""}${s.x},${s.y >= 0 ? "+" : ""}${s.y}`;
}

export function describePlayerAction(a: PlayerAction) {
  switch (a.kind) {
    case "move card": return `moves ${describeCard(a.card)} ${describePath(a.path)}`;
    case "move card to zone": return `moves ${describeCard(a.card)} to ${describeZone(a.zone)}`;
    case "tap": return `taps ${describeCard(a.card)} (or untaps it)`;
    case "transform": return `transforms ${describeCard(a.card)}`;
    case "turn over": return `turns ${describeCard(a.card)} over`;
    case "paste image": return `pastes ${a.image} at ${a.at.x},${a.at.y}`;
    case "move image": return `moves ${a.image} ${describePath(a.path)}`;
    case "resize image": return `resizes ${a.image} ×${a.scale}`;
    case "rotate image": return `rotates ${a.image} by ${a.degrees}°`;
    case "delete image": return `deletes ${a.image}`;
    case "move cursor": return `points at ${a.at.x},${a.at.y}`;
  }
}

/** A player acts through the player face. Not while their pointer is down mid-gesture. */
export class PlayerActs extends Step {
  constructor(readonly name: Name, readonly action: PlayerAction) { super(); }
  check(m: Readonly<TableSketch>) { return !m.holding.has(this.name) && !m.pressing?.has(this.name); }
  act(_m: TableSketch, t: HarnessTable) {
    const outcome = t.faces.player.act(this.name, this.action);
    const kind = `${t.clientKind(this.name)}: ${this.action.kind}`;
    if (outcome === "done") return t.count(kind);
    const why = typeof outcome === "string" ? outcome : `crashed: ${outcome.crashed}`;
    t.count(`${kind}: ${typeof outcome === "string" ? outcome : "Editor crashed"}`);
    t.note(`  (${why})`);
  }
  toString() { return `${this.name} ${describePlayerAction(this.action)}`; }
}

export class ServerActs extends Step {
  constructor(readonly action: ServerAction) { super(); }
  async act(_m: TableSketch, t: HarnessTable) {
    const outcome = await t.faces.server.act(this.action);
    t.count(outcome === "landed" ? this.action.kind : `${this.action.kind}: ${outcome}`);
    if (outcome !== "landed") t.note(`  (${outcome})`);
  }
  toString() {
    const a = this.action;
    return a.kind === "card arrives" ? `${SEATED[a.seat]} plays card${a.n}: it lands on the Stack` : `${describeCard(a.card)} goes back to its library`;
  }
}

class ServerWrites extends Step {
  constructor(readonly edits: ServerEdit[]) { super(); }
  async act(_m: TableSketch, t: SimulatedTable) { t.note(`  ${await t.serverWrite(this.edits)}`); }
  toString() { return `server writes [${this.edits.map(describeEdit).join("; ")}]`; }
}

export class GoAway extends Step {
  constructor(readonly name: Name, readonly closeLateBy: number) { super(); }
  check(m: Readonly<TableSketch>) { return !m.away.has(this.name); }
  act(m: TableSketch, t: HarnessTable) { m.away.add(this.name); t.goAway(this.name, this.closeLateBy); }
  toString() { return `${this.name} goes away${this.closeLateBy ? `, the server hears ${this.closeLateBy}ms late` : ""}`; }
}

export class ComeBack extends Step {
  constructor(readonly name: Name, readonly newSession: boolean) { super(); }
  check(m: Readonly<TableSketch>) { return m.away.has(this.name); }
  act(m: TableSketch, t: HarnessTable) { m.away.delete(this.name); t.comeBack(this.name, this.newSession); }
  toString() { return `${this.name} comes back${this.newSession ? " as a new session" : ""}`; }
}

/**
 * A shared network hiccups, or the ingress does: every player's connection drops at once. Each
 * close reaches the server late, or (later than tldraw's 20 s idle timeout) never in time: the
 * server cancels the silent sessions itself and prunes them.
 */
export class EveryoneDrops extends Step {
  constructor(readonly closesLateBy: number[]) { super(); }
  check(m: Readonly<TableSketch>) { return m.away.size < PLAYERS.length; }
  act(m: TableSketch, t: HarnessTable) {
    PLAYERS.forEach((n, i) => {
      if (m.away.has(n)) return;
      m.away.add(n);
      t.goAway(n, this.closesLateBy[i]);
    });
  }
  toString() { return `everyone's network drops; the server hears ${PLAYERS.map((n, i) => `${n} ${this.closesLateBy[i]}ms late`).join(", ")}`; }
}

export class EveryoneComesBack extends Step {
  check(m: Readonly<TableSketch>) { return m.away.size > 0; }
  act(m: TableSketch, t: HarnessTable) {
    for (const n of m.away) t.comeBack(n, false);
    m.away.clear();
  }
  toString() { return "everyone's network comes back"; }
}

export class Reload extends Step {
  constructor(readonly name: Name) { super(); }
  check(m: Readonly<TableSketch>) { return !m.away.has(this.name); }
  act(m: TableSketch, t: HarnessTable) { m.holding.delete(this.name); m.pressing?.delete(this.name); t.reload(this.name); }
  toString() { return `${this.name} reloads the tab`; }
}

export class Partition extends Step {
  constructor(readonly name: Name) { super(); }
  check(m: Readonly<TableSketch>) { return !m.partitioned.has(this.name); }
  act(m: TableSketch, t: HarnessTable) { m.partitioned.add(this.name); t.network.partition(this.name); }
  toString() { return `partition ${this.name}`; }
}

export class Heal extends Step {
  check(m: Readonly<TableSketch>) { return m.partitioned.size > 0; }
  act(m: TableSketch, t: HarnessTable) { m.partitioned.clear(); t.network.heal(); }
  toString() { return "heal"; }
}

export class Delay extends Step {
  constructor(readonly name: Name, readonly ms: number) { super(); }
  act(_m: TableSketch, t: HarnessTable) { t.network.setLatency(this.name, this.ms, Math.floor(this.ms / 4)); }
  toString() { return `${this.name}'s link takes ${this.ms}ms, give or take ${Math.floor(this.ms / 4)}`; }
}

export class Advance extends Step {
  constructor(readonly ms: number) { super(); }
  act(_m: TableSketch, t: HarnessTable) { t.advance(this.ms); }
  toString() { return `advance ${this.ms}ms`; }
}

export class Quiesce extends Step {
  act(_m: TableSketch, t: HarnessTable) {
    if (!t.quiesce()) throw new Error(`never quiesced${tail(t)}`);
    t.invariants.checkPresence("after quiesce");
    const diverged = t.divergence();
    if (diverged.length) throw new Error(`O1 after quiesce:\n  ${diverged.join("\n  ")}${tail(t)}`);
  }
  toString() { return "quiesce"; }
}

/** Faults ws never commits: it doesn't duplicate, drop, or reorder frames inside a connection. */
class WireFault extends Step {
  constructor(readonly fault: WireFaultKind, readonly name: Name, readonly direction: Direction) { super(); }
  act(_m: TableSketch, t: HarnessTable) {
    const n = t.network;
    const hit = this.fault === "duplicate" ? n.duplicateFrame(this.name, this.direction) : this.fault === "drop" ? n.dropFrame(this.name, this.direction) : n.swapFrames(this.name, this.direction);
    if (!hit) t.note("  (no frame in flight)");
  }
  toString() { return `${this.fault} a ${this.direction} frame of ${this.name}`; }
}

export type WireFaultKind = "duplicate" | "drop" | "swap";

export const name = fc.constantFrom(...PLAYERS);
export const coord = fc.integer({ min: -50, max: 500 });

export const advanceMs = fc.oneof(
  { weight: 6, arbitrary: fc.constantFrom(16, 33, 50, 100) },
  { weight: 3, arbitrary: fc.integer({ min: 0, max: 3_000 }) },
  { weight: 1, arbitrary: fc.integer({ min: 5_000, max: 25_000 }) }
);

/**
 * Commands over a reliable network: everything ws can do to a connection, plus time and server
 * writes. Edits reach the slots `slot` picks.
 */
export function tableCommandsOver(slot: fc.Arbitrary<number>): fc.Arbitrary<TableCommand>[] {
  const clientEdit: fc.Arbitrary<ClientEdit> = fc.oneof(
    { weight: 3, arbitrary: fc.record({ op: fc.constant("put" as const), slot, variant: fc.nat(9) }) },
    { weight: 5, arbitrary: fc.record({ op: fc.constant("move" as const), slot, x: coord, y: coord }) },
    { weight: 2, arbitrary: fc.record({ op: fc.constant("type" as const), slot, text: fc.constantFrom("a", "bc", "AAAA"), append: fc.boolean() }) },
    { weight: 2, arbitrary: fc.record({ op: fc.constant("remove" as const), slot }) },
    { weight: 1, arbitrary: fc.record({ op: fc.constant("putMany" as const), count: fc.integer({ min: 10, max: 60 }) }) },
    { weight: 1, arbitrary: fc.record({ op: fc.constant("putHuge" as const), chars: fc.integer({ min: 1_000, max: 6_000 }) }) }
  );

  const serverEdit: fc.Arbitrary<ServerEdit> = fc.oneof(
    { weight: 3, arbitrary: fc.record({ op: fc.constant("put" as const), slot, variant: fc.nat(9) }) },
    { weight: 3, arbitrary: fc.record({ op: fc.constant("patch" as const), slot, x: coord, y: coord }) },
    { weight: 1, arbitrary: fc.record({ op: fc.constant("remove" as const), slot }) }
  );

  return [
    fc.tuple(name, fc.array(clientEdit, { minLength: 1, maxLength: 4 })).map(([n, e]) => new Edit(n, e)),
    fc.tuple(name, fc.array(clientEdit, { minLength: 1, maxLength: 4 })).map(([n, e]) => new Edit(n, e)),
    fc.tuple(name, fc.array(clientEdit, { minLength: 1, maxLength: 4 })).map(([n, e]) => new Edit(n, e)),
    fc.tuple(name, coord, coord).map(([n, x, y]) => new PlayerActs(n, { kind: "move cursor", at: { x, y } })),
    fc.array(serverEdit, { minLength: 1, maxLength: 3 }).map((e) => new ServerWrites(e)),
    fc.array(serverEdit, { minLength: 1, maxLength: 3 }).map((e) => new ServerWrites(e)),
    fc.tuple(name, fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 15_000 }))).map(([n, late]) => new GoAway(n, late)),
    fc.tuple(name, fc.boolean()).map(([n, fresh]) => new ComeBack(n, fresh)),
    fc.tuple(name, fc.boolean()).map(([n, fresh]) => new ComeBack(n, fresh)),
    name.map((n) => new Reload(n)),
    name.map((n) => new Partition(n)),
    fc.constant(new Heal()),
    fc.tuple(name, fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 400 }))).map(([n, ms]) => new Delay(n, ms)),
    advanceMs.map((ms) => new Advance(ms)),
    advanceMs.map((ms) => new Advance(ms)),
    advanceMs.map((ms) => new Advance(ms)),
    fc.constant(new Quiesce()),
  ];
}

/** The whole table's network drops at once, and comes back. */
export const everyoneDropsAndComesBack: fc.Arbitrary<TableCommand>[] = [
  fc.array(fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 30_000 })), { minLength: PLAYERS.length, maxLength: PLAYERS.length }).map((late) => new EveryoneDrops(late)),
  fc.constant(new EveryoneComesBack()),
];

export const tableCommands = tableCommandsOver(fc.integer({ min: 0, max: SLOTS.length - 1 }));

const direction = fc.constantFrom<Direction>("client→server", "server→client");

/** Commands that break ws's promises inside a connection. */
export const wireFaultCommands = (fault: WireFaultKind): fc.Arbitrary<TableCommand>[] => [
  fc.tuple(name, direction).map(([n, d]) => new WireFault(fault, n, d)),
];

/** After the commands: heal, bring everyone back, reload crashed tabs, quiesce, then O1 for every client and O2 once more. */
export function settleAndCheck(table: HarnessTable, sketch: TableSketch) {
  table.network.heal();
  for (const n of sketch.away) table.comeBack(n, false);
  for (const n of table.crashed()) {
    table.note(`${n}'s Editor crashed; ${n} reloads`);
    table.count("Editor crashed");
    table.reload(n);
  }
  if (!table.quiesce()) throw new Error(`never quiesced at the end${tail(table)}`);
  table.invariants.checkPresence("at the end");
  const rejected = table.rejected();
  if (rejected.length) throw new Error(`the server refused clients: ${rejected.join("; ")}${tail(table)}`);
  const stranded = table.stranded();
  if (stranded.length) throw new Error(`still offline after the end: ${stranded.join(", ")}${tail(table)}`);
  const diverged = table.divergence();
  if (diverged.length) throw new Error(`O1 at the end:\n  ${diverged.join("\n  ")}${tail(table)}`);
  failOnViolations(table, "the end");
}
