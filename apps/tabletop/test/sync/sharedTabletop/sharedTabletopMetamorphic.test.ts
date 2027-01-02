import { describe, expect, it } from "vitest";
import fc from "fast-check";
import type { Direction, Frame } from "../network";
import { startSimulation } from "../simulation";
import { describePlayerAction, failOnViolations, PLAYERS, tail, type Name } from "../tableCommands";
import type { PlayerAction, ServerAction } from "../tableFaces";
import { instanceId } from "../tableSetting";
import { differingEntities, type TableState } from "../tableState";
import { settleTheSharedTabletop } from "./sharedTabletopCommands";
import { aSharedTabletopGame, startSimulatedSharedTabletop } from "./simulatedSharedTabletop";

/**
 * One game, played two ways, ends at one table (see `metamorphic.ts`). ann acts on seat 0's cards
 * and bo on seat 1's, so delivery order can't change the ending. Nothing is set aside: tldraw loses
 * an action set back around a disconnect, and the shared tabletop may not. Except a drop: a hand goes with its
 * connection, so the player with the fault changes cards and drops none. The reference model judges their drops.
 */
const RUNS = Math.max(1, Math.round(Number(process.env.SYNC_SEEDS ?? 400) / 2));
const NO_ONE = { away: new Set<Name>(), partitioned: new Set<Name>(), holding: new Set<Name>() };

type Op = { player: "ann" | "bo"; action: PlayerAction } | { server: ServerAction } | { ms: number };
type Fault =
  | { kind: "disconnect"; player: Name; closeLateBy: number; awayMs: number }
  | { kind: "duplicate" | "drop" | "swap"; player: Name; direction: Direction };
interface Playing {
  seed: number;
  links?: Record<Name, [number, number]>;
  fault?: { at: number; fault: Fault };
}

const step = fc.record({ x: fc.integer({ min: -120, max: 120 }), y: fc.integer({ min: -120, max: 120 }) });
const path = fc.array(step, { minLength: 1, maxLength: 6 });
const op: fc.Arbitrary<Op> = fc.oneof(
  {
    weight: 6,
    arbitrary: fc.tuple(fc.constantFrom(0, 1), fc.integer({ min: 0, max: 1 })).chain(([seat, n]) => {
      const player = seat === 0 ? ("ann" as const) : ("bo" as const);
      const card = instanceId(seat, n);
      const zone = fc.constantFrom("stack", `playmat of seat-${seat}`, `graveyard of seat-${seat}`, `library of seat-${seat}`);
      return fc.oneof(
        { weight: 3, arbitrary: path.map((path): Op => ({ player, action: { kind: "move card", card, path } })) },
        { weight: 3, arbitrary: fc.constantFrom("tap" as const, "transform" as const, "turn over" as const).map((kind): Op => ({ player, action: { kind, card } })) },
        { weight: 2, arbitrary: zone.map((zone): Op => ({ player, action: { kind: "move card to zone", card, zone } })) }
      );
    }),
  },
  { weight: 3, arbitrary: fc.oneof(fc.constantFrom(0, 16, 33), fc.integer({ min: 0, max: 600 })).map((ms): Op => ({ ms })) }
);
const ops = fc.array(op, { minLength: 1, maxLength: 25 });
const seed = fc.integer();
const player = fc.constantFrom<Name>(...PLAYERS);
const direction = fc.constantFrom<Direction>("client→server", "server→client");
const link = fc.tuple(fc.integer({ min: 0, max: 300 }), fc.integer({ min: 0, max: 80 }));
const links = fc.record({ ann: link, bo: link, cy: link });
const disconnect: fc.Arbitrary<Fault> = fc.record({ kind: fc.constant("disconnect" as const), player, closeLateBy: fc.integer({ min: 0, max: 8_000 }), awayMs: fc.integer({ min: 0, max: 3_000 }) });
const onTheWire = (kind: "duplicate" | "drop" | "swap"): fc.Arbitrary<Fault> => fc.record({ kind: fc.constant(kind), player, direction });

const describeOp = (op: Op) => ("ms" in op ? `advance ${op.ms}ms` : "server" in op ? JSON.stringify(op.server) : `${op.player} ${describePlayerAction(op.action)}`);

async function play(ops: Op[], { seed, links, fault }: Playing, frameLog?: Frame[]): Promise<{ table: TableState; trace: string }> {
  const sim = startSimulation({ seed });
  const table = startSimulatedSharedTabletop(sim, { frameLog });
  // The news of an empty hand can overtake the news of its drop.
  if (fault?.fault.kind === "swap") {
    const { violations } = table.invariants;
    table.invariants.violations = () => violations().filter((v) => !v.includes("flicker: "));
  }
  try {
    await aSharedTabletopGame(table);
    for (const [n, [ms, jitter]] of Object.entries(links ?? {})) table.network.setLatency(n, ms, jitter);
    for (let i = 0; i <= ops.length; i++) {
      if (fault?.at === i) {
        const f = fault.fault;
        table.note(JSON.stringify(f));
        if (f.kind === "disconnect") {
          table.goAway(f.player, f.closeLateBy);
          table.advance(f.awayMs);
          table.comeBack(f.player, false);
        } else ({ duplicate: table.network.duplicateFrame, drop: table.network.dropFrame, swap: table.network.swapFrames })[f.kind](f.player, f.direction);
      }
      const op = ops[i];
      if (!op) continue;
      table.note(describeOp(op));
      if ("ms" in op) table.advance(op.ms);
      else if ("player" in op) table.faces.player.act(op.player, op.action);
      else await table.faces.server.act(op.server);
      failOnViolations(table, describeOp(op));
    }
    // Long enough for a ping to show a gap, and for a tab to give up on an answer.
    table.advance(15_000);
    settleTheSharedTabletop(table, NO_ONE);
    return { table: table.faces.server.table(), trace: tail(table) };
  } finally {
    table.end();
    sim.end();
  }
}

/** Every fault but a duplicate can end a connection, and with it a hold. */
const mayEndAHold = (fault: Fault) => fault.kind !== "duplicate";
const isDropBy = (player: Name, op: Op) => "player" in op && op.player === player && op.action.kind.startsWith("move card");

async function alike(ops: Op[], a: Playing, b: Playing) {
  const first = await play(ops, a);
  const second = await play(ops, b);
  const differs = differingEntities(first.table, second.table);
  if (differs.length) throw new Error(`the two runs end at different tables, on ${differs.join(", ")}\nfirst run:${first.trace}\nsecond run:${second.trace}`);
}

describe("one game on the shared tabletop, played two ways, ends at one table", () => {
  const withFault = (fault: fc.Arbitrary<Fault>) =>
    fc.assert(
      fc.asyncProperty(ops.chain((o) => fc.tuple(fc.constant(o), fc.record({ at: fc.integer({ min: 0, max: o.length }), fault }))), seed, links, ([all, f], s, l) => {
        const o = mayEndAHold(f.fault) ? all.filter((op) => !isDropBy(f.fault.player, op)) : all;
        return alike(o, { seed: s, links: l }, { seed: s, links: l, fault: { ...f, at: Math.min(f.at, o.length) } });
      }),
      { numRuns: RUNS }
    );

  it("under different latencies and seeds", () => fc.assert(fc.asyncProperty(ops, seed, seed, links, (o, a, b, l) => alike(o, { seed: a }, { seed: b, links: l })), { numRuns: RUNS }), 300_000);
  it("with a disconnect and reconnect inserted", () => withFault(disconnect), 300_000);
  it("with a frame duplicated", () => withFault(onTheWire("duplicate")), 300_000);
  it("with a frame dropped, which ws never does", () => withFault(onTheWire("drop")), 300_000);
  it("with two frames swapped, which ws never does", () => withFault(onTheWire("swap")), 300_000);
});

it("the shared tabletop replays every frame on one seed, and other frames on another", async () => {
  const game: Op[] = [
    { player: "ann", action: { kind: "move card", card: "s0c0", path: [{ x: 5, y: 5 }] } },
    { ms: 200 },
    { player: "ann", action: { kind: "tap", card: "s0c0" } },
    { player: "bo", action: { kind: "transform", card: "s1c0" } },
    { player: "ann", action: { kind: "turn over", card: "s0c0" } },
    { player: "bo", action: { kind: "move card to zone", card: "s1c0", zone: "library of seat-1" } },
    { ms: 6_000 },
  ];
  const frames = async (seed: number) => {
    const log: Frame[] = [];
    await play(game, { seed }, log);
    return log;
  };
  const first = await frames(42);
  expect(first.length).toBeGreaterThan(20);
  expect(await frames(42)).toEqual(first);
  expect(await frames(43)).not.toEqual(first);
});
