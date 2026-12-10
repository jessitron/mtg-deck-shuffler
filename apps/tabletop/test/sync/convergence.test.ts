import { describe, it } from "vitest";
import { checkGeneratedRuns } from "./generatedRuns";
import type { Batching } from "./simulatedTime";
import type { SimulatedTable } from "./simulatedTable";
import { PLAYERS, tableCommands, wireFaultCommands } from "./tableCommands";

/** Wire ops: 400 runs per property by default (about 1.5 s each). See `generatedRuns.ts` for SYNC_SEEDS, SYNC_REPLAY, SYNC_STATS. */
const RUNS = Number(process.env.SYNC_SEEDS ?? 400);

async function threeHeadlessPlayers(table: SimulatedTable) {
  for (const n of PLAYERS) table.join(n);
  table.quiesce();
}

describe.each<Batching>(["browser", "test"])("tldraw converges and loses no acknowledged write, %s batching", (batching) => {
  it("over a reliable network: delay, partition, disconnect, late close, reload, server writes", () =>
    checkGeneratedRuns({ label: "wire ops", batching, commands: tableCommands, runs: RUNS, setUp: threeHeadlessPlayers }), 300_000);

  it("over a wire that duplicates frames inside a connection", () =>
    checkGeneratedRuns({ label: "wire ops, duplicated frames", batching, commands: [...tableCommands, ...wireFaultCommands("duplicate")], runs: RUNS, setUp: threeHeadlessPlayers }), 300_000);
});
