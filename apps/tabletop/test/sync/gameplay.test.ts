// @vitest-environment jsdom
import { describe, it } from "vitest";
import { domainCommands, EDITOR_PLAYER, playOpeningCards, SEATED } from "./domainCommands";
import { checkGeneratedRuns } from "./generatedRuns";
import type { Batching } from "./simulatedTime";
import type { SimulatedTable } from "./simulatedTable";
import fc from "fast-check";
import { PLAYERS, tableCommandsOver } from "./tableCommands";
import { setTheTable } from "./tableSetting";
import { SLOTS } from "./wireOps";

/**
 * Domain ops through a real Editor, mixed with wire ops in one run: ann plays in an Editor, bo
 * and cy are headless, the server lands cards, and the network misbehaves. O1 and O2 as for wire
 * ops. An Editor run costs more, so fewer by default; `SYNC_SEEDS` scales these too.
 */
const RUNS = Math.max(1, Math.round(Number(process.env.SYNC_SEEDS ?? 400) / 2));

/** Bindings stay out: an Editor drops one that lands mid-delete, and never converges (see `tldrawEditorQuirks.test.ts`). */
const wireOps = tableCommandsOver(fc.constantFrom(...SLOTS.flatMap((kind, i) => (kind === "binding" ? [] : [i]))));

async function aGameInProgress(table: SimulatedTable) {
  for (const n of PLAYERS) table.join(n, n === EDITOR_PLAYER ? "editor" : "headless");
  table.quiesce();
  await table.writeOnServer(setTheTable(SEATED.length));
  await playOpeningCards(table);
  table.quiesce();
}

describe.each<Batching>(["browser", "test"])("players at an Editor, among wire ops, %s batching", (batching) => {
  it("converge and lose no acknowledged write", () =>
    checkGeneratedRuns({ label: "domain + wire ops", batching, commands: [...domainCommands, ...wireOps], runs: RUNS, setUp: aGameInProgress }), 300_000);
});
