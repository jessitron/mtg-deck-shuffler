import fc from "fast-check";
import { describe, it } from "vitest";
import type { Batching } from "./simulatedTime";
import { startSimulatedTable } from "./simulatedTable";
import { startSimulation } from "./simulation";
import { PLAYERS, settleAndCheck, tableCommands, wireFaultCommands, type TableSketch } from "./tableCommands";

/**
 * O1 and O2 over generated play. `SYNC_SEEDS` sets runs per property: 400 by default (about 1.5 s each), tens of thousands for a nightly run.
 * To replay a failure exactly, set `SYNC_REPLAY` to `{"seed":…,"path":"…","replayPath":"…"}`: seed and
 * path from fast-check's report, replayPath from the comment at the end of the counterexample.
 */
const RUNS = Number(process.env.SYNC_SEEDS ?? 400);
const { replayPath, ...replay } = process.env.SYNC_REPLAY
  ? (JSON.parse(process.env.SYNC_REPLAY) as { seed: number; path: string; replayPath?: string })
  : { replayPath: undefined };
/** Smaller than the browser's 256K so big pushes reach chunking without huge records. */
const MAX_MESSAGE_CHARS = 4_096;

/** Totals across runs, printed when `SYNC_STATS` is set: is the generator reaching the places it should? */
const totals = { runs: 0, commands: 0, simulatedMs: 0, pushes: {} as Record<string, number>, acknowledgments: {} as Record<string, number> };
const add = (into: Record<string, number>, from: Record<string, number>) => {
  for (const [k, v] of Object.entries(from)) into[k] = (into[k] ?? 0) + v;
};

function playProperty(batching: Batching, commands: typeof tableCommands) {
  return fc.asyncProperty(fc.integer(), fc.commands(commands, { maxCommands: 60, size: "medium", replayPath }), async (seed, cmds) => {
    const sim = startSimulation({ seed, batching });
    const table = startSimulatedTable(sim, { maxMessageChars: MAX_MESSAGE_CHARS, opensRace: !!process.env.SYNC_OPENS_RACE });
    try {
      for (const n of PLAYERS) table.join(n);
      table.quiesce();
      const sketch: TableSketch = { away: new Set(), partitioned: new Set() };
      await fc.asyncModelRun(() => ({ model: sketch, real: { table } }), cmds);
      settleAndCheck(table, sketch);
      totals.runs++;
      totals.commands += [...cmds].length;
      totals.simulatedMs += sim.time.now() - sim.startedAt;
      add(totals.pushes, table.model.stats().pushes);
      add(totals.acknowledgments, table.model.stats().acknowledgments);
    } finally {
      table.end();
      sim.end();
    }
  });
}

async function check(batching: Batching, commands: typeof tableCommands) {
  const started = performance.now();
  Object.assign(totals, { runs: 0, commands: 0, simulatedMs: 0, pushes: {}, acknowledgments: {} });
  try {
    await fc.assert(playProperty(batching, commands), { numRuns: RUNS, ...replay });
  } finally {
    if (process.env.SYNC_STATS) {
      const seconds = (performance.now() - started) / 1000;
      process.stderr.write(`[${batching}] ${JSON.stringify({ ...totals, runsPerSecond: Math.round(totals.runs / seconds) })}\n`);
    }
  }
}

describe.each<Batching>(["browser", "test"])("tldraw converges and loses no acknowledged write, %s batching", (batching) => {
  it("over a reliable network: delay, partition, disconnect, late close, reload, server writes", () => check(batching, tableCommands), 300_000);

  it("over a wire that duplicates frames inside a connection", () => check(batching, [...tableCommands, ...wireFaultCommands("duplicate")]), 300_000);
});
