import { describe, it } from "vitest";
import { checkGeneratedRuns } from "../generatedRuns";
import { wireFaultCommands } from "../tableCommands";
import { sharedTabletopCommands, settleTheSharedTabletop } from "./sharedTabletopCommands";
import { aSharedTabletopGame, startSimulatedSharedTabletop } from "./simulatedSharedTabletop";

/** `SYNC_SEEDS`, `SYNC_REPLAY` and `SYNC_STATS` work as in `generatedRuns.ts`. */
const RUNS = Number(process.env.SYNC_SEEDS ?? 400);
const tabletop = { batching: "browser" as const, runs: RUNS, startTable: startSimulatedSharedTabletop, setUp: aSharedTabletopGame, settle: settleTheSharedTabletop };

describe("the shared tabletop meets every sync objective", () => {
  it("over a reliable network, with a Spine that comes and goes", () => checkGeneratedRuns({ ...tabletop, label: "shared tabletop", commands: sharedTabletopCommands }), 300_000);
  it("over a wire that duplicates frames", () => checkGeneratedRuns({ ...tabletop, label: "shared tabletop, duplicated frames", commands: [...sharedTabletopCommands, ...wireFaultCommands("duplicate")] }), 300_000);
  it("with news landing between a player's frames", () => checkGeneratedRuns({ ...tabletop, label: "shared tabletop, finer steps", commands: sharedTabletopCommands, stepsPerFrame: 4 }), 300_000);
});
