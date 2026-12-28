import fc from "fast-check";
import { aCommanderGameInProgress, card, EDITOR_PLAYER, playersAct } from "./domainCommands";
import type { SpineMood } from "./recordingSpine";
import { startSimulatedTable } from "./simulatedTable";
import { startSimulation } from "./simulation";
import type { Batching } from "./simulatedTime";
import { ComeBack, Delay, GoAway, name, PlayerActs, Reload, SEATED, ServerActs, settleAndCheck, tail, type TableSketch, type TableUnderTest } from "./tableCommands";
import type { ServerAction } from "./tableFaces";
import { instanceId, seatId } from "./tableSetting";
import { startSpineSide, type SpineSide } from "./tldrawSpine";

/**
 * Objective 6 over generated play: cards go back to their libraries while tabs drop and reload,
 * and while the Spine is slow, down, or loses its answers.
 */
interface GameWithASpine extends TableUnderTest {
  side: SpineSide;
}

type SpineCommand = fc.AsyncCommand<TableSketch, GameWithASpine, true>;

abstract class WithTheSpine implements SpineCommand {
  check() { return true as const; }
  async run(_m: TableSketch, r: GameWithASpine) {
    r.table.note(this.toString());
    await this.act(r);
  }
  abstract act(r: GameWithASpine): void | Promise<void>;
  abstract toString(): string;
}

class DropOnLibrary extends PlayerActs {
  constructor(readonly card: string, readonly seat: number) {
    super(EDITOR_PLAYER, { kind: "move card to zone", card, zone: `library of ${seatId(seat)}` });
  }
  override async run(m: TableSketch, r: TableUnderTest) {
    (r as GameWithASpine).side.hears.playerReturns(this.name, this.card);
    await super.run(m, r);
  }
}

/** The server acts on the Spine's word. The oracle watches frames, so it's told here. */
class SpineSays extends ServerActs {
  constructor(action: ServerAction) { super(action); }
  override async run(m: TableSketch, r: TableUnderTest) {
    const { side } = r as GameWithASpine;
    side.report();
    if (this.action.kind === "card returns") side.hears.serverReturns(this.action.card);
    await super.run(m, r);
    side.report();
  }
}

class TimePasses extends WithTheSpine {
  constructor(readonly ms: number) { super(); }
  act({ side }: GameWithASpine) { return side.advance(this.ms); }
  toString() { return `${this.ms}ms pass`; }
}

class SpineIs extends WithTheSpine {
  constructor(readonly mood: SpineMood) { super(); }
  act({ side }: GameWithASpine) { side.spine.mood = this.mood; }
  toString() { return `the Spine: ${this.mood}`; }
}

class RequestsTake extends WithTheSpine {
  constructor(readonly tabToServer: number, readonly serverToSpine: number) { super(); }
  act({ side }: GameWithASpine) { Object.assign(side.http.latency, { tabToServer: this.tabToServer, serverToSpine: this.serverToSpine }); }
  toString() { return `requests take ${this.tabToServer}ms to the server, ${this.serverToSpine}ms to the Spine`; }
}

const ms = fc.oneof(fc.constantFrom(16, 50, 100), fc.integer({ min: 0, max: 2_000 }));
const hop = fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 1_500 }));
const seat = fc.integer({ min: 0, max: SEATED.length - 1 });
/** Mostly the card's own library, which takes it. */
const drop = card.chain((c) => fc.oneof({ weight: 5, arbitrary: fc.constant(Number(c[1])) }, { weight: 1, arbitrary: seat }).map((s) => new DropOnLibrary(c, s)));

const commands: fc.Arbitrary<SpineCommand>[] = [
  drop,
  drop,
  drop,
  ...(playersAct as fc.Arbitrary<SpineCommand>[]).slice(0, 5),
  fc.tuple(seat, fc.integer({ min: 0, max: 2 })).map(([s, n]) => new SpineSays({ kind: "card arrives", seat: s, n })),
  fc.tuple(seat, fc.integer({ min: 0, max: 2 })).map(([s, n]) => new SpineSays({ kind: "card arrives", seat: s, n })),
  card.map((c) => new SpineSays({ kind: "card returns", card: c })),
  fc.constantFrom<SpineMood>("listening", "listening", "down", "answers get lost").map((m) => new SpineIs(m)),
  fc.tuple(hop, hop).map(([a, b]) => new RequestsTake(a, b)),
  ms.map((t) => new TimePasses(t)),
  ms.map((t) => new TimePasses(t)),
  ms.map((t) => new TimePasses(t)),
  name.map((n) => new GoAway(n, 0)),
  fc.tuple(name, fc.boolean()).map(([n, fresh]) => new ComeBack(n, fresh)),
  name.map((n) => new Reload(n)),
  fc.tuple(name, fc.integer({ min: 0, max: 300 })).map(([n, t]) => new Delay(n, t)),
];

/** Fails, with a shrunk trace, when a return the table accepted never reached the Spine. */
export async function checkSpineRuns(batching: Batching, runs: number) {
  const totals: Record<string, number> = {};
  const count = (what: string, n = 1) => (totals[what] = (totals[what] ?? 0) + n);
  try {
    await fc.assert(
      fc.asyncProperty(fc.integer(), fc.commands(commands, { maxCommands: 40, size: "medium" }), async (seed, cmds) => {
        const sim = startSimulation({ seed, batching });
        const table = startSimulatedTable(sim, { maxMessageChars: 4_096 });
        let side: SpineSide | undefined;
        try {
          await aCommanderGameInProgress(table);
          const spineSide = (side = startSpineSide(sim, table));
          const sketch: TableSketch = { away: new Set(), partitioned: new Set(), holding: new Set() };
          await fc.asyncModelRun(() => ({ model: sketch, real: { table, side: spineSide } }), cmds);
          for (const n of sketch.away) table.comeBack(n, false);
          sketch.away.clear();
          for (const n of table.crashed()) table.reload(n);
          if (!(await spineSide.quiesce())) throw new Error(`never quiesced${tail(table)}`);
          settleAndCheck(table, sketch);
          const { missed, misnamed, untrue, pinned } = spineSide.report();
          if (missed.length) throw new Error(`the Spine missed:\n  ${missed.join("\n  ")}${tail(table)}`);
          count("runs");
          count("heard", spineSide.heard().length);
          count("misnamed (pinned)", misnamed.length);
          count("untrue (pinned)", untrue.length);
          count("taken by an earlier swallow (pinned)", pinned.length);
        } finally {
          side?.end();
          table.end();
          sim.end();
        }
      }),
      { numRuns: runs, endOnFailure: !!process.env.SYNC_NO_SHRINK }
    );
  } finally {
    if (process.env.SYNC_STATS) process.stderr.write(`[the Spine hears, ${batching}] ${JSON.stringify(totals)}\n`);
  }
}
