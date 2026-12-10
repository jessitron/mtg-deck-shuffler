import { afterEach, describe, expect, it } from "vitest";
import type { TLRecord } from "@tldraw/tlschema";
import { cardShapeId } from "../../src/shared/mtgCardShape";
import { card } from "./cards";
import type { Frame } from "./network";
import type { Batching } from "./simulatedTime";
import { startSimulatedTable, type SimulatedTable } from "./simulatedTable";
import { startSimulation, type Simulation } from "./simulation";

const byId = (records: TLRecord[]) => Object.fromEntries(records.map((r) => [r.id, r]));

describe.each<Batching>(["browser", "test"])("one headless client, %s batching", (batching) => {
  let sim: Simulation;
  let table: SimulatedTable;
  let frames: Frame[];

  function connect() {
    sim = startSimulation({ seed: 1, batching });
    frames = [];
    table = startSimulatedTable(sim, { frameLog: frames });
    table.join("ann");
    sim.time.advance(100);
    const client = table.client("ann");
    const pageId = client.documentRecords().find((r) => r.typeName === "page")!.id;
    return { client, pageId };
  }

  afterEach(() => {
    table.end();
    sim.end();
  });

  it("puts a card the server sees, and follows the server when it moves the card", async () => {
    const { client, pageId } = connect();
    expect(client.isLoaded()).toBe(true);
    expect(table.syncTable.activeSessionCount()).toBe(1);

    const id = cardShapeId("instance-1");
    client.store.put([card(pageId, 100)]);
    sim.time.advance(100);
    expect(byId(table.syncTable.records())[id]).toMatchObject({ x: 100, y: 200 });

    await table.syncTable.write((writer) => writer.put({ ...writer.get(id)!, x: 400, y: 500 } as TLRecord));
    sim.time.advance(100);

    expect(client.store.get(id)).toMatchObject({ x: 400, y: 500 });
    expect(byId(client.documentRecords())).toEqual(byId(table.syncTable.records()));
    expect(client.syncErrors()).toEqual([]);
    expect(table.dials("ann")).toBe(1);
  });

  it("batches pushes the way the mode says", () => {
    const { client, pageId } = connect();
    const pushesBefore = frames.filter((f) => f.text.startsWith('{"type":"push"')).length;

    for (const x of [1, 2, 3]) client.store.put([card(pageId, x)]);
    sim.time.advance(100);

    const pushes = frames.filter((f) => f.text.startsWith('{"type":"push"')).length - pushesBefore;
    expect(pushes).toBe(batching === "browser" ? 1 : 3);
  });
});
