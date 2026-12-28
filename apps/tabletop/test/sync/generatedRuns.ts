import fc from "fast-check";
import type { HarnessTable } from "./harnessTable";
import type { Batching } from "./simulatedTime";
import { startSimulatedTable, type SimulatedTable, type SimulatedTableOptions } from "./simulatedTable";
import { startSimulation, type Simulation } from "./simulation";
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

export interface GeneratedRuns<T extends HarnessTable = SimulatedTable> {
  label: string;
  batching: Batching;
  commands: fc.Arbitrary<TableCommand>[];
  runs: number;
  /** Seats the players and sets the table, before the commands. */
  setUp(table: T): Promise<void>;
  /** The network delivers this many times a frame; 1 by default. */
  stepsPerFrame?: number;
  /** The table under test; tldraw's by default. */
  startTable?(sim: Simulation): T;
  /** More for tldraw's table, beyond what every run gets. */
  tableOptions?: SimulatedTableOptions;
  /** After the commands: settle the table and hold it to the oracles. `settleAndCheck` by default. */
  settle?(table: T, sketch: TableSketch): void | Promise<void>;
}

const add = (into: Record<string, number>, from: Record<string, number>) => {
  for (const [k, v] of Object.entries(from)) into[k] = (into[k] ?? 0) + v;
};

export async function checkGeneratedRuns<T extends HarnessTable = SimulatedTable>({
  label,
  batching,
  stepsPerFrame,
  commands,
  runs,
  setUp,
  tableOptions = {},
  startTable = (sim) => startSimulatedTable(sim, { maxMessageChars: MAX_MESSAGE_CHARS, ...tableOptions }) as HarnessTable as T,
  settle = settleAndCheck,
}: GeneratedRuns<T>) {
  const totals = { runs: 0, commands: 0, simulatedMs: 0, model: {} as Record<string, Record<string, number>>, happened: {} as Record<string, number>, logged: {} as Record<string, number> };
  const property = fc.asyncProperty(fc.integer(), fc.commands(commands, { maxCommands: 60, size: "medium", replayPath }), async (seed, cmds) => {
    const sim = startSimulation({ seed, batching, stepsPerFrame });
    const table = startTable(sim);
    try {
      await setUp(table);
      const sketch: TableSketch = { away: new Set(), partitioned: new Set(), holding: new Set() };
      await fc.asyncModelRun(() => ({ model: sketch, real: { table } }), cmds);
      await settle(table, sketch);
      totals.runs++;
      totals.commands += [...cmds].length;
      totals.simulatedMs += sim.time.now() - sim.startedAt;
      for (const [group, counts] of Object.entries(table.model.stats())) add((totals.model[group] ??= {}), counts);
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
      process.stderr.write(`[${label}, ${batching}] ${JSON.stringify({ runs: totals.runs, commands: totals.commands, simulatedMs: totals.simulatedMs, ...totals.model, happened: totals.happened, logged: totals.logged, runsPerSecond: Math.round(totals.runs / seconds) })}\n`);
    }
  }
}
