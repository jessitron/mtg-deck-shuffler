import { afterEach, describe, expect, it } from "vitest";
import type { TLRecord } from "@tldraw/tlschema";
import { ZERO_INDEX_KEY, getIndexAbove } from "@tldraw/utils";
import { tldrawSyncTable } from "../../src/server/syncTable";
import { tableSchema } from "../../src/server/tableSchema";
import { mtgCardShape } from "../../src/server/tableFurniture";
import { cardShapeId } from "../../src/shared/mtgCardShape";
import { linkClientToTable, type Frame } from "./clientLink";
import { startHeadlessClient, type HeadlessClient } from "./headlessClient";
import { startSimulatedTime, type Batching, type SimulatedTime } from "./simulatedTime";

const byId = (records: TLRecord[]) => Object.fromEntries(records.map((r) => [r.id, r]));

const card = (pageId: string, x: number) =>
  mtgCardShape({
    id: cardShapeId("instance-1"),
    pageId,
    x,
    y: 200,
    w: 63,
    h: 88,
    index: getIndexAbove(ZERO_INDEX_KEY),
    instanceId: "instance-1",
    cardDefinitionId: "def-1",
    cardSource: "scryfall",
    cardName: "Lightning Bolt",
    frontImageUrl: "https://example.test/bolt.jpg",
    backImageUrl: null,
    face: "front",
    faceDown: false,
    sleeveColor: null,
    cardBackImageUrl: null,
    owner: "seat-0000001",
    isCommander: false,
  });

describe.each<Batching>(["browser", "test"])("one headless client, %s batching", (batching) => {
  let time: SimulatedTime;
  let client: HeadlessClient;
  let frames: Frame[];
  const syncTable = () => tldrawSyncTable({ schema: tableSchema, onSessionRemoved() {} });

  function connect(table = syncTable()) {
    time = startSimulatedTime({ batching });
    frames = [];
    const link = linkClientToTable(table, "session-a", frames);
    time.afterEachStep(() => link.deliver());
    client = startHeadlessClient(link.clientSocket);
    link.open();
    time.advance(100);
    const pageId = client.documentRecords().find((r) => r.typeName === "page")!.id;
    return { table, link, pageId };
  }

  afterEach(() => {
    client.close();
    time.stop();
  });

  it("puts a card the server sees, and follows the server when it moves the card", async () => {
    const { table, link, pageId } = connect();
    expect(client.isLoaded()).toBe(true);
    expect(table.activeSessionCount()).toBe(1);

    const id = cardShapeId("instance-1");
    client.store.put([card(pageId, 100)]);
    time.advance(100);
    expect(byId(table.records())[id]).toMatchObject({ x: 100, y: 200 });

    await table.write((writer) => writer.put({ ...writer.get(id)!, x: 400, y: 500 } as TLRecord));
    time.advance(100);

    expect(client.store.get(id)).toMatchObject({ x: 400, y: 500 });
    expect(byId(client.documentRecords())).toEqual(byId(table.records()));
    expect(client.syncErrors()).toEqual([]);
    expect(link.restartRequests()).toBe(0);
  });

  it("batches pushes the way the mode says", () => {
    const { pageId } = connect();
    const pushesBefore = frames.filter((f) => f.text.startsWith('{"type":"push"')).length;

    for (const x of [1, 2, 3]) client.store.put([card(pageId, x)]);
    time.advance(100);

    const pushes = frames.filter((f) => f.text.startsWith('{"type":"push"')).length - pushesBefore;
    expect(pushes).toBe(batching === "browser" ? 1 : 3);
  });
});
