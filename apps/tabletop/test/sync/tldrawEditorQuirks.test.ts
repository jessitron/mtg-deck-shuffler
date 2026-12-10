// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { undo } from "./playerActions";
import type { Batching } from "./simulatedTime";
import { startSimulatedTable, type SimulatedTable } from "./simulatedTable";
import { startSimulation, type Simulation } from "./simulation";
import { slotId } from "./wireOps";

/**
 * What generated runs with an Editor client found tldraw doing, each kept as the shrunk trace
 * that shows it. Like `tldrawSyncQuirks.test.ts`: these pass while tldraw behaves this way, and
 * each is a question for Jess, not a spec.
 */
describe.each<Batching>(["browser", "test"])("tldraw Editor quirks, %s batching", (batching) => {
  let sim: Simulation;
  let table: SimulatedTable;

  afterEach(() => {
    table.end();
    sim.end();
  });

  it("SURPRISE: a binding that lands while the Editor's delete of its shape is unacknowledged is deleted on that client only (a side effect during rebase is never pushed), and it never converges", async () => {
    sim = startSimulation({ seed: 0, batching });
    table = startSimulatedTable(sim);
    table.join("ann", "editor");
    table.join("bo");
    expect(table.quiesce()).toBe(true);
    const binding = slotId(6);

    table.network.setLatency("ann", 200);
    table.edit("ann", [{ op: "putHuge", chars: 1000 }]);
    expect(table.quiesce()).toBe(true);

    expect(undo(table.editorClient("ann"))).toBe(true);
    await table.serverWrite([{ op: "put", slot: 6, variant: 0 }]);

    expect(table.quiesce()).toBe(true);
    table.advance(60_000);
    expect(table.syncTable.records().some((r) => r.id === binding)).toBe(true);
    expect(table.client("bo").store.get(binding as never)).toBeDefined();
    expect(table.divergence()).toEqual([`ann differs from the server on ${binding}`]);
  });
});
