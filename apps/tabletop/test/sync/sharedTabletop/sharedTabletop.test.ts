import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { checkGeneratedRuns } from "../generatedRuns";
import { wireFaultCommands } from "../tableCommands";
import { sharedTabletopCommands, settleTheSharedTabletop } from "./sharedTabletopCommands";
import { startSimulation } from "../simulation";
import type { CardOnTable } from "../tableState";
import { aSharedTabletopGame, startSimulatedSharedTabletop, uuidOf } from "./simulatedSharedTabletop";

/** `SYNC_SEEDS`, `SYNC_REPLAY` and `SYNC_STATS` work as in `generatedRuns.ts`. */
const RUNS = Number(process.env.SYNC_SEEDS ?? 400);
const tabletop = { batching: "browser" as const, runs: RUNS, startTable: startSimulatedSharedTabletop, setUp: aSharedTabletopGame, settle: settleTheSharedTabletop };

describe("the shared tabletop meets every sync objective", () => {
  it("over a reliable network, with a Spine that comes and goes", () => checkGeneratedRuns({ ...tabletop, label: "shared tabletop", commands: sharedTabletopCommands }), 300_000);
  it("over a wire that duplicates frames", () => checkGeneratedRuns({ ...tabletop, label: "shared tabletop, duplicated frames", commands: [...sharedTabletopCommands, ...wireFaultCommands("duplicate")] }), 300_000);
  it("with news landing between a player's frames", () => checkGeneratedRuns({ ...tabletop, label: "shared tabletop, finer steps", commands: sharedTabletopCommands, stepsPerFrame: 4 }), 300_000);
});

const CHANGES = {
  tap: { shows: (c: CardOnTable) => c.tapped, hears: ["card.tapped", "card.untapped"] },
  transform: { shows: (c: CardOnTable) => c.face === "back", hears: ["card.transformed", "card.transformed"] },
  "turn over": { shows: (c: CardOnTable) => c.faceDown, hears: ["card.turned-face-down", "card.turned-face-up"] },
};

/** Both see the card before either's action reaches the other. */
it.each(["tap", "transform", "turn over"] as const)("two players who %s one card at once never undo each other, whatever the wire does", (kind) =>
  fc.assert(
    fc.asyncProperty(
      fc.integer(),
      fc.record({ ann: fc.integer({ min: 0, max: 400 }), bo: fc.integer({ min: 0, max: 400 }) }),
      fc.boolean(),
      fc.constantFrom("none", "duplicate", "drop", "disconnect"),
      async (seed, latency, startsChanged, fault) => {
        const sim = startSimulation({ seed });
        const table = startSimulatedSharedTabletop(sim);
        try {
          await aSharedTabletopGame(table);
          const act = (who: "ann" | "bo") => table.faces.player.act(who, { kind, card: "s0c0" });
          if (startsChanged) act("ann");
          table.quiesce();
          const before = table.reachedTheSpine().length;
          for (const who of ["ann", "bo"] as const) table.network.setLatency(who, latency[who]);
          expect([act("ann"), act("bo")]).toEqual(["done", "done"]);
          if (fault === "duplicate") table.network.duplicateFrame("ann", "client→server");
          if (fault === "drop") table.network.dropFrame("ann", "client→server");
          if (fault === "disconnect") {
            table.goAway("ann", 50);
            table.comeBack("ann", false);
          }
          table.advance(15_000);
          expect(table.quiesce()).toBe(true);
          expect(table.divergence()).toEqual([]);
          const { shows, hears } = CHANGES[kind];
          expect(shows(table.faces.server.table().cards.s0c0)).toBe(!startsChanged);
          expect(table.reachedTheSpine().slice(before).map((e) => [e.name, e.payload.card.instanceId])).toEqual([[hears[startsChanged ? 1 : 0], uuidOf("s0c0")]]);
        } finally {
          table.end();
          sim.end();
        }
      }
    ),
    { numRuns: RUNS }
  ), 300_000);
