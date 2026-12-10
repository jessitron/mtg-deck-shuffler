import fc from "fast-check";
import type { Direction } from "./network";
import type { SimulatedTable } from "./simulatedTable";
import { SLOTS, type ClientEdit, type ServerEdit } from "./wireOps";

export const PLAYERS = ["ann", "bo", "cy"] as const;
export type Name = (typeof PLAYERS)[number];

/** What the generator needs to know to pick sensible next commands. */
export interface TableSketch {
  away: Set<Name>;
  partitioned: Set<Name>;
  /** Players with the pointer down on a card, mid-drag. */
  holding: Set<Name>;
}

export interface TableUnderTest {
  table: SimulatedTable;
}

export type TableCommand = fc.AsyncCommand<TableSketch, TableUnderTest, true>;

/** Every command ends by holding the server to the reference model (O2) and every tab to the sync invariants (O5). */
export function failOnViolations(table: SimulatedTable, after: string) {
  table.model.checkTable(after);
  const violations = table.model.violations();
  if (violations.length) throw new Error(`O2 after ${after}:\n  ${violations.join("\n  ")}${tail(table)}`);
  table.invariants.observeTabs();
  const broken = table.invariants.violations();
  if (broken.length) throw new Error(`O5 after ${after}:\n  ${broken.join("\n  ")}${tail(table)}`);
}

export function tail(table: SimulatedTable) {
  const logs = table.logged();
  const notes = table.notes();
  return (
    `\nwhat happened (seed ${table.seed}):\n  ${notes.slice(-40).join("\n  ")}` +
    (logs.length ? `\ntldraw logged (last 8 of ${logs.length}):\n  ${logs.slice(-8).join("\n  ")}` : "")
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
  abstract act(m: TableSketch, table: SimulatedTable): void | Promise<void>;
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

class MovePointer extends Step {
  constructor(readonly name: Name, readonly x: number, readonly y: number) { super(); }
  act(_m: TableSketch, t: SimulatedTable) { t.movePointer(this.name, this.x, this.y); }
  toString() { return `${this.name} points at ${this.x},${this.y}`; }
}

class ServerWrites extends Step {
  constructor(readonly edits: ServerEdit[]) { super(); }
  async act(_m: TableSketch, t: SimulatedTable) { t.note(`  ${await t.serverWrite(this.edits)}`); }
  toString() { return `server writes [${this.edits.map(describeEdit).join("; ")}]`; }
}

export class GoAway extends Step {
  constructor(readonly name: Name, readonly closeLateBy: number) { super(); }
  check(m: Readonly<TableSketch>) { return !m.away.has(this.name); }
  act(m: TableSketch, t: SimulatedTable) { m.away.add(this.name); t.goAway(this.name, this.closeLateBy); }
  toString() { return `${this.name} goes away${this.closeLateBy ? `, the server hears ${this.closeLateBy}ms late` : ""}`; }
}

export class ComeBack extends Step {
  constructor(readonly name: Name, readonly newSession: boolean) { super(); }
  check(m: Readonly<TableSketch>) { return m.away.has(this.name); }
  act(m: TableSketch, t: SimulatedTable) { m.away.delete(this.name); t.comeBack(this.name, this.newSession); }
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
  act(m: TableSketch, t: SimulatedTable) {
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
  act(m: TableSketch, t: SimulatedTable) {
    for (const n of m.away) t.comeBack(n, false);
    m.away.clear();
  }
  toString() { return "everyone's network comes back"; }
}

export class Reload extends Step {
  constructor(readonly name: Name) { super(); }
  check(m: Readonly<TableSketch>) { return !m.away.has(this.name); }
  act(m: TableSketch, t: SimulatedTable) { m.holding.delete(this.name); t.reload(this.name); }
  toString() { return `${this.name} reloads the tab`; }
}

class Partition extends Step {
  constructor(readonly name: Name) { super(); }
  check(m: Readonly<TableSketch>) { return !m.partitioned.has(this.name); }
  act(m: TableSketch, t: SimulatedTable) { m.partitioned.add(this.name); t.network.partition(this.name); }
  toString() { return `partition ${this.name}`; }
}

class Heal extends Step {
  check(m: Readonly<TableSketch>) { return m.partitioned.size > 0; }
  act(m: TableSketch, t: SimulatedTable) { m.partitioned.clear(); t.network.heal(); }
  toString() { return "heal"; }
}

export class Delay extends Step {
  constructor(readonly name: Name, readonly ms: number) { super(); }
  act(_m: TableSketch, t: SimulatedTable) { t.network.setLatency(this.name, this.ms, Math.floor(this.ms / 4)); }
  toString() { return `${this.name}'s link takes ${this.ms}ms, give or take ${Math.floor(this.ms / 4)}`; }
}

export class Advance extends Step {
  constructor(readonly ms: number) { super(); }
  act(_m: TableSketch, t: SimulatedTable) { t.advance(this.ms); }
  toString() { return `advance ${this.ms}ms`; }
}

export class Quiesce extends Step {
  act(_m: TableSketch, t: SimulatedTable) {
    if (!t.quiesce()) throw new Error(`never quiesced${tail(t)}`);
    t.invariants.checkPresence("after quiesce");
    t.invariants.checkFlickers("after quiesce");
    const diverged = t.divergence();
    if (diverged.length) throw new Error(`O1 after quiesce:\n  ${diverged.join("\n  ")}${tail(t)}`);
  }
  toString() { return "quiesce"; }
}

/** Faults ws never commits: it doesn't duplicate, drop, or reorder frames inside a connection. */
class WireFault extends Step {
  constructor(readonly fault: WireFaultKind, readonly name: Name, readonly direction: Direction) { super(); }
  act(_m: TableSketch, t: SimulatedTable) {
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
    fc.tuple(name, coord, coord).map(([n, x, y]) => new MovePointer(n, x, y)),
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

export const tableCommands = tableCommandsOver(fc.integer({ min: 0, max: SLOTS.length - 1 }));

const direction = fc.constantFrom<Direction>("client→server", "server→client");

/** Commands that break ws's promises inside a connection. */
export const wireFaultCommands = (fault: WireFaultKind): fc.Arbitrary<TableCommand>[] => [
  fc.tuple(name, direction).map(([n, d]) => new WireFault(fault, n, d)),
];

/** After the commands: heal, bring everyone back, reload crashed tabs, quiesce, then O1 for every client and O2 once more. */
export function settleAndCheck(table: SimulatedTable, sketch: TableSketch) {
  table.network.heal();
  for (const n of sketch.away) table.comeBack(n, false);
  for (const n of table.crashed()) {
    table.note(`${n}'s Editor crashed; ${n} reloads`);
    table.count("Editor crashed");
    table.reload(n);
  }
  if (!table.quiesce()) throw new Error(`never quiesced at the end${tail(table)}`);
  table.invariants.checkPresence("at the end");
  table.invariants.checkFlickers("at the end");
  const rejected = table.rejected();
  if (rejected.length) throw new Error(`the server refused clients: ${rejected.join("; ")}${tail(table)}`);
  const stranded = table.stranded();
  if (stranded.length) throw new Error(`still offline after the end: ${stranded.join(", ")}${tail(table)}`);
  const diverged = table.divergence();
  if (diverged.length) throw new Error(`O1 at the end:\n  ${diverged.join("\n  ")}${tail(table)}`);
  failOnViolations(table, "the end");
}
