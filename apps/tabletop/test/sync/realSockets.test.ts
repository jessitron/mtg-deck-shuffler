import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocket } from "ws";
import { TLSyncErrorCloseEventCode } from "@tldraw/sync-core";
import { getOrCreateRoom } from "../../src/server/rooms";
import { startServer } from "../../src/server/server";
import { startClientEndpoint, type ClientEndpoint } from "./clientEndpoint";
import { startHeadlessClient, type HeadlessClient } from "./headlessClient";
import { realNetwork } from "./realNetwork";
import { applyServerWrites } from "./serverWrite";
import { differingEntities, projectRecords } from "./tableState";
import { applyClientEdit, recordFor, slotId } from "./wireOps";

/**
 * The same clients the simulation drives, over real ws through `server.ts`'s upgrade. The
 * simulation finds the bugs; these say the wiring is there.
 */
let server: Server;
let url: string;
let tabs: Array<{ endpoint: ClientEndpoint; client: HeadlessClient }> = [];

beforeAll(async () => {
  server = await startServer(0);
  url = `http://localhost:${(server.address() as AddressInfo).port}`;
});
afterEach(() => {
  for (const { client, endpoint } of tabs) {
    client.close();
    endpoint.dispose();
  }
  tabs = [];
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

async function sitDown(slug: string, name: string) {
  const endpoint = startClientEndpoint({ name, tabId: `${name}-tab`, network: realNetwork(url, slug), random: Math.random });
  const client = startHeadlessClient(endpoint.socket);
  const tab = { endpoint, client };
  tabs.push(tab);
  await vi.waitFor(() => expect(client.isLoaded() && client.sync.isConnectedToRoom).toBe(true), 5_000);
  return tab;
}

const everyoneShows = (slug: string, check: (card: any) => void) =>
  vi.waitFor(() => {
    const table = projectRecords(getOrCreateRoom(slug).syncTable.records());
    check(table.cards["slot-0"]);
    for (const { client } of tabs) expect(differingEntities(table, projectRecords(client.documentRecords()))).toEqual([]);
  }, 10_000);

it("one player's move and the server's own reach everyone", async () => {
  const slug = "real-moves";
  const ann = await sitDown(slug, "ann");
  await sitDown(slug, "bo");
  await applyServerWrites(getOrCreateRoom(slug).syncTable, [{ kind: "put", record: recordFor(0, 1) }]);
  await everyoneShows(slug, (card) => expect(card).toMatchObject({ x: 10 }));
  applyClientEdit(ann.client.store, { op: "move", slot: 0, x: 300, y: 40 });
  await everyoneShows(slug, (card) => expect(card).toMatchObject({ x: 300, y: 40 }));
}, 20_000);

it("a player who drops, moves a card, and comes back catches up, and the move reaches everyone", async () => {
  const slug = "real-drop";
  await sitDown(slug, "ann");
  const bo = await sitDown(slug, "bo");
  const { syncTable } = getOrCreateRoom(slug);
  await applyServerWrites(syncTable, [{ kind: "put", record: recordFor(0, 1) }]);
  await everyoneShows(slug, (card) => expect(card).toBeDefined());

  bo.endpoint.goAway();
  await vi.waitFor(() => expect(syncTable.activeSessionCount()).toBe(1), 5_000);
  applyClientEdit(bo.client.store, { op: "move", slot: 0, x: 77, y: 88 });
  await applyServerWrites(syncTable, [{ kind: "put", record: recordFor(2, 3) }]);
  bo.endpoint.comeBack();
  await everyoneShows(slug, (card) => expect(card).toMatchObject({ x: 77, y: 88 }));
  expect(bo.client.store.get(slotId(2) as never)).toBeDefined();
}, 20_000);

it("an out-of-date client is refused for good", async () => {
  const ws = new WebSocket(`${url.replace(/^http/, "ws")}/connect/real-refusal?sessionId=old`);
  const closed = new Promise<{ code: number; reason: string }>((resolve) => ws.on("close", (code, reason) => resolve({ code, reason: reason.toString() })));
  ws.on("open", () => ws.send(JSON.stringify({ type: "connect", connectRequestId: "old", lastServerClock: 0, protocolVersion: 1, schema: {} })));
  expect(await closed).toEqual({ code: TLSyncErrorCloseEventCode, reason: "CLIENT_TOO_OLD" });
}, 10_000);
