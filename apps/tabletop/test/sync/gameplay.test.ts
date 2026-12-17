// @vitest-environment jsdom
import { describe, it } from "vitest";
import fc from "fast-check";
import { aCommanderGame, playersAct, serverActs } from "./domainCommands";
import { checkGeneratedRuns } from "./generatedRuns";
import type { Batching } from "./simulatedTime";
import { everyoneDropsAndComesBack, tableCommandsOver } from "./tableCommands";
import { tldrawGestures } from "./tldrawGestures";
import { SLOTS } from "./wireOps";

/**
 * A game through the faces, mixed with tldraw's gestures and wire ops in one run: ann plays in
 * an Editor, bo and cy are headless, the server lands and returns cards, and the network
 * misbehaves. O1 and O2 as for wire ops. An Editor run costs more, so fewer by default;
 * `SYNC_SEEDS` scales these too.
 */
const RUNS = Math.max(1, Math.round(Number(process.env.SYNC_SEEDS ?? 400) / 2));

/** Bindings stay out: an Editor drops one that lands mid-delete, and never converges (see `tldrawEditorQuirks.test.ts`). */
const wireOps = tableCommandsOver(fc.constantFrom(...SLOTS.flatMap((kind, i) => (kind === "binding" ? [] : [i]))));

describe.each<Batching>(["browser", "test"])("players at a table, among wire ops, %s batching", (batching) => {
  it("converge and lose no acknowledged write", () =>
    checkGeneratedRuns({
      label: "actions + gestures + wire ops",
      batching,
      commands: [...playersAct, ...serverActs, ...tldrawGestures, ...everyoneDropsAndComesBack, ...wireOps],
      runs: RUNS,
      setUp: aCommanderGame,
    }), 300_000);
});
