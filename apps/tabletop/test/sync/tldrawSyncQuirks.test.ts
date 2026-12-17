import { afterEach, describe, expect, it } from "vitest";
import type { Batching } from "./simulatedTime";
import { startSimulatedTable, type SimulatedTable } from "./simulatedTable";
import { startSimulation, type Simulation } from "./simulation";
import { slotEntity, slotId } from "./wireOps";

/**
 * What the generated runs found tldraw doing, each kept as the shrunk trace that shows it. These
 * pass while tldraw behaves this way; one going red means tldraw changed. A replacement need not
 * match them: each is a question for Jess, not a spec.
 */
describe.each<Batching>(["browser", "test"])("tldraw sync quirks, %s batching", (batching) => {
  let sim: Simulation;
  let table: SimulatedTable;

  function seat() {
    sim = startSimulation({ seed: 0, batching });
    table = startSimulatedTable(sim);
    for (const n of ["ann", "bo", "cy"]) table.join(n);
    expect(table.quiesce()).toBe(true);
  }

  afterEach(() => {
    table.end();
    sim.end();
  });

  it("SURPRISE: a lost patch is never noticed: the client stays behind the server for good (tldraw trusts ws to deliver every frame)", async () => {
    seat();
    await table.serverWrite([{ op: "put", slot: 0, variant: 0 }]);
    expect(table.network.dropFrame("ann", "server→client")).toBe(true);

    expect(table.quiesce()).toBe(true);
    table.advance(60_000);
    expect(table.divergence()).toEqual([`ann differs from the server on ${slotEntity(0)}`]);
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
    expect(table.divergence()).toEqual([`bo differs from the server on ${slotEntity(3)}`]);
  });
});

/**
 * While a push is in flight, a client that goes offline and undoes that change squashes the two
 * into nothing. On reconnect it re-pushes nothing, and takes the server's copy of the first
 * change. O1 holds: everyone agrees, on the change the player took back. These tests pin it.
 */
describe.each<Batching>(["browser", "test"])("tldraw loses a revert made offline, %s batching", (batching) => {
  let sim: Simulation;
  let table: SimulatedTable;

  async function seatWithACard() {
    sim = startSimulation({ seed: 0, batching });
    table = startSimulatedTable(sim);
    for (const n of ["ann", "bo"]) table.join(n);
    expect(table.quiesce()).toBe(true);
    await table.serverWrite([{ op: "put", slot: 0, variant: 0 }]);
    table.network.setLatency("ann", 50);
    expect(table.quiesce()).toBe(true);
  }

  function goOfflineWhileThePushIsInFlight() {
    table.advance(32);
    expect(table.network.deliverable()).toBeGreaterThan(0);
    table.goAway("ann", 0);
  }

  afterEach(() => {
    table.end();
    sim.end();
  });

  const onServer = (id: string) => table.syncTable.records().find((r) => r.id === id) as any;

  it("SURPRISE: a card moved and moved back offline, while the first move's push is unacknowledged, ends up moved", async () => {
    await seatWithACard();
    table.edit("ann", [{ op: "move", slot: 0, x: 300, y: 300 }]);
    goOfflineWhileThePushIsInFlight();
    table.edit("ann", [{ op: "move", slot: 0, x: 0, y: 200 }]);
    expect((table.client("ann").store.get(slotId(0) as never) as any).x).toBe(0);

    table.comeBack("ann", false);
    expect(table.quiesce()).toBe(true);
    expect((table.client("ann").store.get(slotId(0) as never) as any).x).toBe(300);
    expect(onServer(slotId(0)).x).toBe(300);
    expect(table.divergence()).toEqual([]);
  });

  it("SURPRISE: a record put and removed offline, while the put's push is unacknowledged, comes back", async () => {
    await seatWithACard();
    table.edit("ann", [{ op: "put", slot: 2, variant: 0 }]);
    goOfflineWhileThePushIsInFlight();
    table.edit("ann", [{ op: "remove", slot: 2 }]);
    expect(table.client("ann").store.get(slotId(2) as never)).toBeUndefined();

    table.comeBack("ann", false);
    expect(table.quiesce()).toBe(true);
    expect(table.client("ann").store.get(slotId(2) as never)).toBeDefined();
    expect(onServer(slotId(2))).toBeDefined();
    expect(table.divergence()).toEqual([]);
  });
});

/** Found by more seeds of O1, browser batching only: it needs a push waiting for the next frame. */
describe("tldraw sync quirks, browser batching", () => {
  let sim: Simulation;
  let table: SimulatedTable;

  afterEach(() => {
    table.end();
    sim.end();
  });

  it("SURPRISE: a client that sets a field back to its value from before a rebase, while its push waits for the next frame, never sends that change, and never converges", () => {
    sim = startSimulation({ seed: 0, batching: "browser" });
    table = startSimulatedTable(sim);
    for (const n of ["ann", "bo"]) table.join(n);
    expect(table.quiesce()).toBe(true);
    table.edit("ann", [{ op: "put", slot: 0, variant: 0 }]);
    expect(table.quiesce()).toBe(true);

    table.edit("ann", [{ op: "move", slot: 0, x: 0, y: 0 }]);
    table.advance(33);
    table.edit("bo", [{ op: "put", slot: 0, variant: 1 }]);
    table.advance(16);
    table.edit("bo", [{ op: "put", slot: 0, variant: 0 }]);

    expect(table.quiesce()).toBe(true);
    table.advance(60_000);
    const y = (r: any) => r.y;
    expect(y(table.syncTable.records().find((r) => r.id === slotId(0)))).toBe(0);
    expect(y(table.client("bo").store.get(slotId(0) as never))).toBe(200);
    expect(table.divergence()).toEqual([`bo differs from the server on ${slotEntity(0)}`]);
  });

  it("SURPRISE: a record a client puts offline, while that put waits for the next frame, vanishes from that client when its connect reply carries the server's copy, and it never converges", async () => {
    sim = startSimulation({ seed: 0, batching: "browser" });
    table = startSimulatedTable(sim);
    table.join("ann");
    expect(table.quiesce()).toBe(true);
    table.network.partition("ann");
    table.advance(21_217);
    const ann = table.client("ann");
    expect(table.logged()).toContain("warn: Haven't heard from the server in a while, resetting connection...");
    expect(ann.sync.isConnectedToRoom).toBe(false);

    table.edit("ann", [{ op: "put", slot: 0, variant: 1 }]);
    table.network.heal();
    await table.serverWrite([{ op: "put", slot: 0, variant: 0 }]);
    table.advance(5);
    expect(ann.sync.isConnectedToRoom).toBe(true);

    expect(table.quiesce()).toBe(true);
    table.advance(60_000);
    expect(ann.store.get(slotId(0) as never)).toBeUndefined();
    expect((table.syncTable.records().find((r) => r.id === slotId(0)) as any).x).toBe(10);
    expect(table.divergence()).toEqual([`ann differs from the server on ${slotEntity(0)}`]);
  });

  it("SURPRISE: a record a client moves offline, after the server removed it, comes back on that client for good when its connect reply lands before the frame that pushes the move (O1 and O5 set this path aside)", async () => {
    sim = startSimulation({ seed: 0, batching: "browser", stepsPerFrame: 2 });
    table = startSimulatedTable(sim);
    for (const n of ["ann", "bo"]) table.join(n);
    expect(table.quiesce()).toBe(true);
    await table.serverWrite([{ op: "put", slot: 0, variant: 1 }]);
    expect(table.quiesce()).toBe(true);

    table.goAway("bo", 0);
    await table.serverWrite([{ op: "remove", slot: 0 }]);
    table.edit("bo", [{ op: "move", slot: 0, x: 0, y: 0 }]);
    table.comeBack("bo", false);

    expect(table.quiesce()).toBe(true);
    table.advance(60_000);
    expect(table.client("bo").store.get(slotId(0) as never)).toBeDefined();
    expect(table.syncTable.records().find((r) => r.id === slotId(0))).toBeUndefined();
    expect(table.notes().join("\n")).toContain(`bo's tab: the connect reply removes ${slotId(0)}, while the tab's write to it waits for a frame`);
    expect(table.invariants.isPinned("bo", slotEntity(0))).toBe(true);
    expect(table.divergence()).toEqual([]);
    expect(table.invariants.violations()).toEqual([]);
  });
});
