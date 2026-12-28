import { afterEach, describe, expect, it } from "vitest";
import type { Batching } from "./simulatedTime";
import { startSimulatedTable, type SimulatedTable } from "./simulatedTable";
import { startSimulation, type Simulation } from "./simulation";
import { slotId } from "./wireOps";

describe.each<Batching>(["browser", "test"])("a simulated table, %s batching", (batching) => {
  let sim: Simulation;
  let table: SimulatedTable;

  function seat(...names: string[]) {
    sim = startSimulation({ seed: 7, batching });
    table = startSimulatedTable(sim);
    for (const n of names) table.join(n);
    expect(table.quiesce()).toBe(true);
  }

  afterEach(() => {
    table.end();
    sim.end();
  });

  const serverHas = (id: string) => table.syncTable.records().find((r) => r.id === id) as any;

  it("two players see each other's edits once it quiesces", () => {
    seat("ann", "bo");
    table.edit("ann", [{ op: "put", slot: 0, variant: 1 }]);
    table.edit("bo", [{ op: "put", slot: 2, variant: 2 }, { op: "type", slot: 2, text: "+1", append: true }]);
    expect(table.quiesce()).toBe(true);

    expect(serverHas(slotId(2)).props.text).toBe("2+1");
    expect(table.divergence()).toEqual([]);
    expect(table.model.violations()).toEqual([]);
    expect(table.model.stats().pushes.applied).toBeGreaterThan(0);
  });

  it("a player who goes away misses nothing once they come back", async () => {
    seat("ann", "bo");
    table.goAway("bo", 0);
    table.edit("ann", [{ op: "put", slot: 3, variant: 1 }]);
    await table.serverWrite([{ op: "put", slot: 4, variant: 2 }]);
    table.quiesce();
    table.comeBack("bo", false);
    expect(table.quiesce()).toBe(true);

    expect(table.divergence()).toEqual([]);
    expect(table.stranded()).toEqual([]);
    expect(table.model.violations()).toEqual([]);
  });

  it("a partitioned player's frames wait for the heal, and pings keep it alive through a short one", () => {
    seat("ann", "bo");
    table.network.partition("bo");
    table.edit("bo", [{ op: "put", slot: 0, variant: 3 }]);
    table.advance(2_000);
    expect(serverHas(slotId(0))).toBeUndefined();
    expect(table.network.held()).toBeGreaterThan(0);

    table.network.heal();
    expect(table.quiesce()).toBe(true);
    expect(serverHas(slotId(0))).toBeDefined();
    expect(table.divergence()).toEqual([]);
  });

  it("a big record goes in chunks and arrives whole", () => {
    sim = startSimulation({ seed: 7, batching });
    table = startSimulatedTable(sim, { maxMessageChars: 500 });
    table.join("ann");
    table.join("bo");
    table.quiesce();
    table.edit("ann", [{ op: "putHuge", chars: 2_000 }]);
    expect(table.quiesce()).toBe(true);
    expect(serverHas(slotId(0)).props.cardName).toHaveLength(2_000);
    expect(table.divergence()).toEqual([]);
  });

  it("can reach the late close: the old connection's close lands after the tab reconnects, and ends only the old connection's session", () => {
    seat("ann", "bo");
    table.goAway("bo", 3_000);
    table.comeBack("bo", false);
    table.advance(500);
    expect(table.syncTable.activeSessionCount()).toBe(3);

    table.advance(8_000);
    expect(table.dials("bo")).toBe(2);
    expect(table.removedSessions()).toHaveLength(1);
    expect(table.syncTable.activeSessionCount()).toBe(2);
    expect(table.quiesce()).toBe(true);
    expect(table.stranded()).toEqual([]);
    expect(table.divergence()).toEqual([]);
    expect(table.model.violations()).toEqual([]);
  });

  it("a reload loses a write made offline that never reached the table, and the tab shows the table as the server has it", async () => {
    seat("ann", "bo");
    await table.serverWrite([{ op: "put", slot: 2, variant: 0 }]);
    expect(table.quiesce()).toBe(true);
    table.goAway("bo", 0);
    table.edit("bo", [{ op: "remove", slot: 2 }]);
    table.client("bo").store._flushHistory();
    table.advance(5_000);
    table.network.setLatency("bo", 1);
    table.comeBack("bo", false);
    table.advance(17);
    expect(table.client("bo").sync.isConnectedToRoom).toBe(false);
    table.reload("bo");

    expect(table.quiesce()).toBe(true);
    expect(serverHas(slotId(2))).toBeDefined();
    expect(table.client("bo").store.get(slotId(2) as never)).toBeDefined();
    expect(table.divergence()).toEqual([]);
    expect(table.invariants.violations()).toEqual([]);
  });
});

/** Caught by a generated run: ann's own move, shown first, isn't the news her tab is still waiting to show. */
it("a card taken away and put back while ann moves it is news to her tab, not a flicker", async () => {
  const sim = startSimulation({ seed: 0, batching: "browser" });
  const table = startSimulatedTable(sim);
  try {
    for (const n of ["ann", "bo", "cy"]) table.join(n);
    table.quiesce();
    table.edit("ann", [{ op: "put", slot: 1, variant: 0 }]);
    table.quiesce();
    table.edit("bo", [{ op: "remove", slot: 1 }]);
    table.advance(33);
    await table.serverWrite([{ op: "put", slot: 4, variant: 0 }]);
    await table.serverWrite([{ op: "put", slot: 1, variant: 0 }]);
    table.edit("ann", [{ op: "move", slot: 1, x: 0, y: 0 }]);
    table.invariants.observeTabs();
    expect(table.quiesce()).toBe(true);
    expect(table.invariants.violations()).toEqual([]);
  } finally {
    table.end();
    sim.end();
  }
});
