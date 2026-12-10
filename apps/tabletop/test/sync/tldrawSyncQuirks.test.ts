import { afterEach, describe, expect, it } from "vitest";
import type { Batching } from "./simulatedTime";
import { startSimulatedTable, type SimulatedTable } from "./simulatedTable";
import { startSimulation, type Simulation } from "./simulation";
import { slotId } from "./wireOps";

/**
 * What the generated runs found tldraw doing, each kept as the shrunk trace that shows it. These
 * pass while tldraw behaves this way; one going red means tldraw changed. A replacement need not
 * match them: each is a question for Jess, not a spec.
 */
describe.each<Batching>(["browser", "test"])("tldraw sync quirks, %s batching", (batching) => {
  let sim: Simulation;
  let table: SimulatedTable;

  function seat(opts: { opensRace?: boolean } = {}) {
    sim = startSimulation({ seed: 0, batching });
    table = startSimulatedTable(sim, opts);
    for (const n of ["ann", "bo", "cy"]) table.join(n);
    expect(table.quiesce()).toBe(true);
  }

  afterEach(() => {
    table.end();
    sim.end();
  });

  it("SURPRISE: when a tab's older connection reaches the server after its newer one, the older one takes the session, and the live client waits for a connect reply forever", () => {
    seat({ opensRace: true });
    table.network.setLatency("ann", 56, 14);
    table.reload("ann");
    table.reload("ann");
    table.reload("ann");

    expect(table.quiesce()).toBe(true);
    expect(table.stranded()).toEqual(["ann"]);
    table.advance(60_000);
    expect(table.stranded()).toEqual(["ann"]);
  });

  it("SURPRISE: a lost patch is never noticed: the client stays behind the server for good (tldraw trusts ws to deliver every frame)", async () => {
    seat();
    await table.serverWrite([{ op: "put", slot: 0, variant: 0 }]);
    expect(table.network.dropFrame("ann", "server→client")).toBe(true);

    expect(table.quiesce()).toBe(true);
    table.advance(60_000);
    expect(table.divergence()).toEqual([`ann differs from the server on ${slotId(0)}`]);
  });

  it("SURPRISE: patches applied out of order are never noticed: the client keeps the older value (tldraw trusts ws to keep frames in order)", async () => {
    seat();
    table.network.setLatency("bo", 100);
    await table.serverWrite([{ op: "put", slot: 3, variant: 0 }]);
    table.advance(20);
    await table.serverWrite([{ op: "patch", slot: 3, x: 0, y: 1 }]);
    table.advance(20);
    expect(table.network.swapFrames("bo", "server→client")).toBe(true);

    expect(table.quiesce()).toBe(true);
    expect(table.divergence()).toEqual([`bo differs from the server on ${slotId(3)}`]);
  });
});
