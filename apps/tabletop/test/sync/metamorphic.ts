import { isDeepStrictEqual } from "node:util";
import fc from "fast-check";
import type { TLRecord } from "@tldraw/tlschema";
import type { Direction } from "./network";
import { applyServerWrites, type ServerWrite } from "./serverWrite";
import { startSimulatedTable, type SimulatedTable } from "./simulatedTable";
import type { Batching } from "./simulatedTime";
import { startSimulation } from "./simulation";
import { PLAYERS, tail, type Name } from "./tableCommands";
import { grow, recordFor, SLOTS } from "./wireOps";

/**
 * O4: change how a run's ops reach the server in a way that shouldn't change where it ends.
 *
 * Every record has one owner, a player or the server, and only its owner writes it. With no two
 * writers on a record, delivery order can't change the final table: only each owner's own order
 * matters, and ws keeps that. So one list of ops, played two ways, must end in the same records:
 * different latencies and seeds, a disconnect and reconnect inserted, a frame duplicated, every id
 * renamed by a bijection (the final table renamed the same way).
 */

export type Owner = Name | "server";
export type Naming = (owner: Owner, slot: number) => string;

/** Bindings name other records, so renaming would reach inside them; they stay out. */
export const OWNED_SLOTS = SLOTS.flatMap((kind, i) => (kind === "binding" ? [] : [i]));

export const plainNames: Naming = (owner, slot) => `shape:${owner}-${slot}`;
export const renamedNames: Naming = (owner, slot) => `shape:${slot}${[...owner].reverse().join("")}-renamed`;

export interface OwnedEdit {
  op: "put" | "move" | "type" | "remove";
  slot: number;
}

export type PlayOp = { kind: "edit"; player: Name; edits: OwnedEdit[] } | { kind: "serverWrite"; edits: OwnedEdit[] } | { kind: "advance"; ms: number };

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

/** Every op writes values no other op writes, so no write ever sets a field back to where it was. */
const unique = (opIndex: number, editIndex: number) => opIndex * 10 + editIndex + 1;

function freshRecord(naming: Naming, owner: Owner, slot: number, u: number): TLRecord {
  return { ...recordFor(slot, u), id: naming(owner, slot), x: u, y: u } as TLRecord;
}

function editClient(table: SimulatedTable, naming: Naming, player: Name, edits: OwnedEdit[], opIndex: number) {
  const store = table.client(player).store;
  edits.forEach((e, j) => {
    const u = unique(opIndex, j);
    const id = naming(player, e.slot) as TLRecord["id"];
    const r = store.get(id);
    if (e.op === "put") store.put([freshRecord(naming, player, e.slot, u)]);
    else if (e.op === "remove") store.remove([id]);
    else if (r && e.op === "move") store.put([{ ...r, x: 1000 + u, y: 2000 + u } as TLRecord]);
    else if (r && e.op === "type") store.put([grow(r, `t${u}`, false)]);
  });
}

function serverWrites(table: SimulatedTable, naming: Naming, edits: OwnedEdit[], opIndex: number): ServerWrite[] {
  const exists = new Set(table.syncTable.records().map((r) => r.id as string));
  return edits.flatMap((e, j): ServerWrite[] => {
    const u = unique(opIndex, j);
    const id = naming("server", e.slot);
    if (e.op === "put") {
      exists.add(id);
      return [{ kind: "put", record: freshRecord(naming, "server", e.slot, u) }];
    }
    if (!exists.has(id)) return [];
    if (e.op === "remove") {
      exists.delete(id);
      return [{ kind: "remove", id }];
    }
    return [{ kind: "patch", id, changes: { x: 1000 + u, y: 2000 + u } }];
  });
}

function injectFault(table: SimulatedTable, fault: Fault) {
  if (fault.kind === "duplicate") {
    table.note(`duplicate a ${fault.direction} frame of ${fault.player}`);
    table.network.duplicateFrame(fault.player, fault.direction);
    return;
  }
  table.note(`${fault.player} goes away${fault.closeLateBy ? `, the server hears ${fault.closeLateBy}ms late` : ""}, for ${fault.awayMs}ms${fault.newSession ? ", and comes back as a new session" : ""}`);
  table.goAway(fault.player, fault.closeLateBy);
  table.advance(fault.awayMs);
  table.comeBack(fault.player, fault.newSession);
}

const describe = (op: PlayOp) =>
  op.kind === "advance" ? `advance ${op.ms}ms` : `${op.kind === "edit" ? op.player : "server"} ${op.edits.map((e) => `${e.op} ${e.slot}`).join(", ")}`;

/** Plays the ops, settles, holds the table to O1, O2 and O5, and returns the server's records. */
export async function play(ops: PlayOp[], { seed, batching, naming, links = {}, fault }: Playing): Promise<Map<string, TLRecord>> {
  const sim = startSimulation({ seed, batching });
  const table = startSimulatedTable(sim, { maxMessageChars: 4_096 });
  try {
    for (const n of PLAYERS) table.join(n);
    table.quiesce();
    for (const [n, [ms, jitter]] of Object.entries(links) as Array<[Name, [number, number]]>) table.network.setLatency(n, ms, jitter);
    for (let i = 0; i <= ops.length; i++) {
      if (fault?.at === i) injectFault(table, fault.fault);
      const op = ops[i];
      if (!op) continue;
      table.note(describe(op));
      if (op.kind === "advance") table.advance(op.ms);
      else if (op.kind === "edit") editClient(table, naming, op.player, op.edits, i);
      else {
        const writes = serverWrites(table, naming, op.edits, i);
        if (writes.length) await table.writeOnServer(writes);
      }
      table.invariants.observeTabs();
    }
    if (!table.quiesce()) throw new Error(`never quiesced${tail(table)}`);
    const problems = [...table.divergence(), ...table.stranded().map((n) => `${n} is offline`), ...table.model.violations(), ...table.invariants.violations()];
    if (problems.length) throw new Error(`${problems.join("\n  ")}${tail(table)}`);
    return new Map(table.syncTable.records().map((r) => [r.id as string, r]));
  } finally {
    table.end();
    sim.end();
  }
}

/** Renames the records' ids from one naming to another. Only ids change. */
export function renamed(records: Map<string, TLRecord>, from: Naming, to: Naming): Map<string, TLRecord> {
  const owners: Owner[] = [...PLAYERS, "server"];
  const map = new Map(owners.flatMap((o) => OWNED_SLOTS.map((s) => [from(o, s), to(o, s)] as const)));
  return new Map([...records].map(([id, r]) => [map.get(id) ?? id, { ...r, id: map.get(id) ?? id } as TLRecord]));
}

/** What differs between two final tables, by id. */
export function differences(a: Map<string, TLRecord>, b: Map<string, TLRecord>): string[] {
  return [...new Set([...a.keys(), ...b.keys()])].filter((id) => !isDeepStrictEqual(a.get(id), b.get(id)));
}

const player = fc.constantFrom(...PLAYERS);
const slot = fc.constantFrom(...OWNED_SLOTS);

/** Ops over every edit, or, with `noTakeBacks`, only puts and moves: see `disconnects`. */
export function playOps({ noTakeBacks = false } = {}): fc.Arbitrary<PlayOp[]> {
  const clientEdit = fc.record({ op: noTakeBacks ? fc.constantFrom<OwnedEdit["op"]>("put", "put", "move") : fc.constantFrom<OwnedEdit["op"]>("put", "put", "move", "move", "type", "remove"), slot });
  const serverEdit = fc.record({ op: fc.constantFrom<OwnedEdit["op"]>("put", "put", "move", "remove"), slot });
  const op: fc.Arbitrary<PlayOp> = fc.oneof(
    { weight: 5, arbitrary: fc.record({ kind: fc.constant("edit" as const), player, edits: fc.array(clientEdit, { minLength: 1, maxLength: 3 }) }) },
    { weight: 2, arbitrary: fc.record({ kind: fc.constant("serverWrite" as const), edits: fc.array(serverEdit, { minLength: 1, maxLength: 2 }) }) },
    { weight: 3, arbitrary: fc.record({ kind: fc.constant("advance" as const), ms: fc.oneof(fc.constantFrom(0, 16, 33, 50), fc.integer({ min: 0, max: 600 })) }) }
  );
  return fc.array(op, { minLength: 1, maxLength: 30 });
}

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

export const duplicate: fc.Arbitrary<Fault> = fc.record({ kind: fc.constant("duplicate" as const), player, direction: fc.constantFrom<Direction>("client→server", "server→client") });
