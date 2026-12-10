import fc from "fast-check";
import type { Batching } from "./simulatedTime";
import { startSimulatedTable, type SimulatedTable, type SimulatedTableOptions } from "./simulatedTable";
import { startSimulation } from "./simulation";
import { settleAndCheck, type TableCommand, type TableSketch } from "./tableCommands";

/**
 * O1 and O2 over generated play. `SYNC_SEEDS` sets runs per property, for a nightly run.
 * To replay a failure exactly, set `SYNC_REPLAY` to `{"seed":…,"path":"…","replayPath":"…"}`: seed and
 * path from fast-check's report, replayPath from the comment at the end of the counterexample.
 * `SYNC_NO_SHRINK` reports the first failure as found, unshrunk.
 * `SYNC_STATS` prints totals per property: is the generator reaching the places it should, and how fast?
 */
const { replayPath, ...replay } = process.env.SYNC_REPLAY
  ? (JSON.parse(process.env.SYNC_REPLAY) as { seed: number; path: string; replayPath?: string })
  : { replayPath: undefined };
/** Smaller than the browser's 256K so big pushes reach chunking without huge records. */
const MAX_MESSAGE_CHARS = 4_096;

export interface GeneratedRuns {
  label: string;
  batching: Batching;
  commands: fc.Arbitrary<TableCommand>[];
  runs: number;
  /** Seats the players and sets the table, before the commands. */
  setUp(table: SimulatedTable): Promise<void>;
  /** The network delivers this many times a frame; 1 by default. */
  stepsPerFrame?: number;
  /** More for the table, beyond what every run gets. `SYNC_OPENS_RACE` turns on `opensRace` everywhere. */
  tableOptions?: SimulatedTableOptions;
  /** After the commands: settle the table and hold it to the oracles. `settleAndCheck` by default. */
  settle?(table: SimulatedTable, sketch: TableSketch): void;
}

const add = (into: Record<string, number>, from: Record<string, number>) => {
  for (const [k, v] of Object.entries(from)) into[k] = (into[k] ?? 0) + v;
};

export async function checkGeneratedRuns({ label, batching, stepsPerFrame, commands, runs, setUp, tableOptions = {}, settle = settleAndCheck }: GeneratedRuns) {
  const totals = { runs: 0, commands: 0, simulatedMs: 0, pushes: {} as Record<string, number>, acknowledgments: {} as Record<string, number>, happened: {} as Record<string, number>, logged: {} as Record<string, number> };
  const property = fc.asyncProperty(fc.integer(), fc.commands(commands, { maxCommands: 60, size: "medium", replayPath }), async (seed, cmds) => {
    const sim = startSimulation({ seed, batching, stepsPerFrame });
    const table = startSimulatedTable(sim, { maxMessageChars: MAX_MESSAGE_CHARS, ...tableOptions, opensRace: tableOptions.opensRace || !!process.env.SYNC_OPENS_RACE });
    try {
      await setUp(table);
      const sketch: TableSketch = { away: new Set(), partitioned: new Set(), holding: new Set() };
      await fc.asyncModelRun(() => ({ model: sketch, real: { table } }), cmds);
      settle(table, sketch);
      totals.runs++;
      totals.commands += [...cmds].length;
      totals.simulatedMs += sim.time.now() - sim.startedAt;
      add(totals.pushes, table.model.stats().pushes);
      add(totals.acknowledgments, table.model.stats().acknowledgments);
      add(totals.happened, table.counts());
      for (const line of table.logged()) add(totals.logged, { [line.slice(0, 90)]: 1 });
    } finally {
      table.end();
      sim.end();
    }
  });
  const started = performance.now();
  try {
    await fc.assert(property, { numRuns: runs, endOnFailure: !!process.env.SYNC_NO_SHRINK, ...replay });
  } finally {
    if (process.env.SYNC_STATS) {
      const seconds = (performance.now() - started) / 1000;
      process.stderr.write(`[${label}, ${batching}] ${JSON.stringify({ ...totals, runsPerSecond: Math.round(totals.runs / seconds) })}\n`);
    }
  }
}
