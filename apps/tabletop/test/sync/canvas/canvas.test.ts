import { describe, it } from "vitest";
import { checkGeneratedRuns } from "../generatedRuns";
import { wireFaultCommands } from "../tableCommands";
import { canvasCommands, settleTheCanvas } from "./canvasCommands";
import { aCanvasGame, startSimulatedCanvas } from "./simulatedCanvas";

/** `SYNC_SEEDS`, `SYNC_REPLAY` and `SYNC_STATS` work as in `generatedRuns.ts`. */
const RUNS = Number(process.env.SYNC_SEEDS ?? 400);
const canvas = { batching: "browser" as const, runs: RUNS, startTable: startSimulatedCanvas, setUp: aCanvasGame, settle: settleTheCanvas };

describe("the canvas meets every sync objective", () => {
  it("over a reliable network, with a Spine that comes and goes", () => checkGeneratedRuns({ ...canvas, label: "canvas", commands: canvasCommands }), 300_000);
  it("over a wire that duplicates frames", () => checkGeneratedRuns({ ...canvas, label: "canvas, duplicated frames", commands: [...canvasCommands, ...wireFaultCommands("duplicate")] }), 300_000);
  it("with news landing between a player's frames", () => checkGeneratedRuns({ ...canvas, label: "canvas, finer steps", commands: canvasCommands, stepsPerFrame: 4 }), 300_000);
});
