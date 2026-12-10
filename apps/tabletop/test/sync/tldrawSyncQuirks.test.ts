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

/**
 * Found by O5 (no time travel, no resurrection). While a push is in flight, a client that goes
 * offline and undoes that change squashes the two into nothing. On reconnect it re-pushes
 * nothing, and takes the server's copy of the first change. O1 holds: everyone agrees, on the
 * change the player took back. O5 counts a client's own committed write as paid twice, so it
 * doesn't flag these; these tests do.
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

/** Found by O5 in the card-jump hunt, with an Editor; reproduced headless. Needs racing connections. */
describe("tldraw sync quirks, racing connections", () => {
  let sim: Simulation;
  let table: SimulatedTable;

  afterEach(() => {
    table.end();
    sim.end();
  });

  it("SURPRISE: a reloaded tab can show an empty table: its predecessor's connect reply reaches it, and tldraw takes any message as loaded; then the predecessor's late close cancels its session", async () => {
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
    expect(emptyFrames).toBeGreaterThan(20);
    expect(table.quiesce()).toBe(true);
    expect(ann.documentRecords().length).toBeGreaterThan(0);
    expect(table.divergence()).toEqual([]);
  });
  it("SURPRISE: a tab's stale connection takes its session after the live one got its connect reply; the tab looks online but hears nothing, and its pushes go nowhere, until its own health check redials", async () => {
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
    const x = (records: Iterable<any>, slot: number) => [...records].find((r) => r.id === slotId(slot))?.x;
    let deafSeconds = 0;
    for (let i = 1; ann.sync.isConnectedToRoom && i < 30; i++) {
      table.edit("bo", [{ op: "move", slot: 0, x: i, y: 0 }]);
      table.edit("ann", [{ op: "move", slot: 1, x: i, y: 0 }]);
      table.advance(1_000);
      if (ann.sync.isConnectedToRoom && x(ann.store.allRecords(), 0) !== i && x(table.syncTable.records(), 1) !== i) deafSeconds++;
    }
    expect(deafSeconds).toBeGreaterThan(10);
    expect(table.logged()).toContain("warn: Haven't heard from the server in a while, resetting connection...");

    expect(table.quiesce()).toBe(true);
    expect(table.divergence()).toEqual([]);
    expect(x(table.syncTable.records(), 1)).toBe(x(ann.store.allRecords(), 1));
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
    expect(table.divergence()).toEqual([`bo differs from the server on ${slotId(0)}`]);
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
    expect(table.divergence()).toEqual([`ann differs from the server on ${slotId(0)}`]);
    table.invariants.observeTabs();
    expect(table.invariants.violations()).toEqual([expect.stringContaining(`vanishing: ann's tab loses ${slotId(0)}, which the table holds, and nobody removed it`)]);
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
    expect(table.invariants.isPinned("bo", slotId(0))).toBe(true);
    expect(table.divergence()).toEqual([]);
    expect(table.invariants.violations()).toEqual([]);
    expect(table.invariants.pinnedPaths()).toEqual([expect.stringContaining(`bo's tab sees ${slotId(0)} @ take here again, after a connect reply removed it`)]);
  });
});

/** Found with an Editor in the run; reproduced headless. The window is a few frames wide, in test batching only. */
describe("tldraw sync quirks, test batching", () => {
  let sim: Simulation;
  let table: SimulatedTable;

  afterEach(() => {
    table.end();
    sim.end();
  });

  it("SURPRISE: a tab reloaded under the same session id gets the push_result meant for its dead predecessor's late push, takes it as the ack of its own write, and never sends that write again", async () => {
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
    expect(table.divergence()).toEqual([`cy differs from the server on ${slotId(0)}`]);
    expect(table.model.violations()).toEqual([]);
  });
});
