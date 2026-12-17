import { afterEach, describe, expect, it } from "vitest";
import type { Batching } from "./simulatedTime";
import { startSimulatedTable, type SimulatedTable } from "./simulatedTable";
import { startSimulation, type Simulation } from "./simulation";
import { slotId } from "./wireOps";

/**
 * Objective 4, disconnection heals, when one tab's connections race: an older connection's open,
 * frames, or close reach the server after a newer connection's. Each scenario is a shrunk trace
 * from a generated run in which tldraw's own session handling gave the tab's session to the wrong
 * socket (`FINDINGS.md`). Our table gives each connection its own session, so each tab heals.
 */
let sim: Simulation;
let table: SimulatedTable;

afterEach(() => {
  table.end();
  sim.end();
});

const x = (records: Iterable<any>, slot: number) => [...records].find((r) => r.id === slotId(slot))?.x;

describe.each<Batching>(["browser", "test"])("racing connections, %s batching", (batching) => {
  it("a tab reloaded while its link jitters is online once the table is quiet, though an older connection reaches the server last", () => {
    sim = startSimulation({ seed: 0, batching });
    table = startSimulatedTable(sim, { opensRace: true });
    for (const n of ["ann", "bo", "cy"]) table.join(n);
    expect(table.quiesce()).toBe(true);

    table.network.setLatency("ann", 56, 14);
    table.reload("ann");
    table.reload("ann");
    table.reload("ann");

    expect(table.quiesce()).toBe(true);
    expect(table.stranded()).toEqual([]);
    expect(table.divergence()).toEqual([]);
  });
});

describe("racing connections, test batching", () => {
  it("a reloaded tab never shows an empty table, though its predecessor's connection closes late", async () => {
    sim = startSimulation({ seed: 0, batching: "test" });
    table = startSimulatedTable(sim, { opensRace: true });
    for (const n of ["ann", "bo"]) table.join(n);
    expect(table.quiesce()).toBe(true);
    await table.serverWrite([{ op: "put", slot: 0, variant: 1 }]);
    expect(table.quiesce()).toBe(true);

    table.goAway("ann", 0);
    table.comeBack("ann", false);
    table.network.setLatency("ann", 71, 17);
    table.advance(122);
    table.reload("ann");
    table.goAway("ann", 0);
    table.comeBack("ann", false);

    const ann = table.client("ann");
    let emptyFrames = 0;
    for (let i = 0; i < 40; i++) {
      table.advance(16);
      if (ann.isLoaded() && ann.documentRecords().length === 0) emptyFrames++;
    }
    expect(emptyFrames).toBe(0);
    expect(table.quiesce()).toBe(true);
    expect(table.divergence()).toEqual([]);
  });

  it("a tab whose stale connection reaches the server after its live one hears every move and sends its own", async () => {
    sim = startSimulation({ seed: 0, batching: "test" });
    table = startSimulatedTable(sim, { opensRace: true });
    for (const n of ["ann", "bo"]) table.join(n);
    expect(table.quiesce()).toBe(true);
    await table.serverWrite([{ op: "put", slot: 0, variant: 1 }, { op: "put", slot: 1, variant: 1 }]);
    expect(table.quiesce()).toBe(true);

    table.goAway("ann", 0);
    table.network.setLatency("ann", 300);
    table.comeBack("ann", false);
    table.network.setLatency("ann", 20);
    table.goAway("ann", 0);
    table.comeBack("ann", false);
    table.advance(400);

    const ann = table.client("ann");
    let deafSeconds = 0;
    for (let i = 1; i < 30; i++) {
      table.edit("bo", [{ op: "move", slot: 0, x: i, y: 0 }]);
      table.edit("ann", [{ op: "move", slot: 1, x: i, y: 0 }]);
      table.advance(1_000);
      if (x(ann.store.allRecords(), 0) !== i || x(table.syncTable.records(), 1) !== i) deafSeconds++;
    }
    expect(deafSeconds).toBe(0);
    expect(table.logged()).not.toContain("warn: Haven't heard from the server in a while, resetting connection...");

    expect(table.quiesce()).toBe(true);
    expect(table.divergence()).toEqual([]);
  });

  it("a tab reloaded while its predecessor's push is in flight sends its own write, and the table keeps it", async () => {
    sim = startSimulation({ seed: 0, batching: "test" });
    table = startSimulatedTable(sim, { opensRace: true });
    for (const n of ["ann", "bo", "cy"]) table.join(n);
    expect(table.quiesce()).toBe(true);
    await table.serverWrite([{ op: "put", slot: 0, variant: 1 }]);
    table.network.setLatency("cy", 140);
    expect(table.quiesce()).toBe(true);

    table.edit("cy", [{ op: "move", slot: 0, x: 0, y: 0 }]);
    table.network.setLatency("cy", 100);
    table.reload("cy");
    table.network.setLatency("cy", 1);
    table.edit("cy", [{ op: "put", slot: 0, variant: 0 }]);

    expect(table.quiesce()).toBe(true);
    table.advance(60_000);
    expect(table.divergence()).toEqual([]);
    expect(table.model.violations()).toEqual([]);
  });
});
