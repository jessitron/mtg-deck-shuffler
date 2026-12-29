import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { WebSocket } from "ws";
import { startServer } from "../src/server/server";
import { dispatchSpineEvent } from "../src/server/spineEventDispatch";
import { canvasTableFor } from "../src/server/canvas/canvasTables";
import { getRoomRegistry } from "../src/server/rooms";
import { closeAllSpineSubscriptions } from "./support/closeSpineSubscriptions";
import { slugFor } from "./support/tableSlug";

let server: Server;
let port: number;
beforeAll(async () => {
  server = await startServer(0);
  port = (server.address() as AddressInfo).port;
});
afterAll(() => {
  closeAllSpineSubscriptions();
  return new Promise<void>((resolve) => server.close(() => resolve()));
});

const envelope = (tableId: string, name: string, payload: object, seatId = "ann-1") => ({
  id: randomUUID(), tableId, name, occurredAt: new Date().toISOString(), initiator: { seatId, playerName: "Ann" },
  occurredIn: "shuffler", origin: "shuffler.test", significance: "domain", schemaVersion: 2, payload,
});
const join = (tableId: string, event: object) =>
  fetch(`http://localhost:${port}/api/tables/${tableId}/events`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(event) });
const played = (tableId: string) => envelope(tableId, "card.played", { card: { cardDefinitionId: randomUUID(), instanceId: randomUUID() }, cardName: "Bolt", face: "front", frontImageUrl: "https://example.com/b.jpg", backImageUrl: null, owner: "ann-1", isCommander: false, gameCardIndex: 1 });
const tldrawCards = (slug: string) => getRoomRegistry().get(slug)!.syncTable.records().filter((r: any) => r.type === "mtg-card");

describe("one table's Spine events reach both canvases, each once", () => {
  it("a seat and a card", async () => {
    const slug = slugFor("canvas-both");
    const joined = envelope(slug, "seat.joined", { deckName: "Blame Game" });
    expect((await join(slug, joined)).status).toBe(201);
    expect((await join(slug, joined)).status).toBe(200);
    const card = played(slug);
    await dispatchSpineEvent(slug, card);
    await dispatchSpineEvent(slug, card);
    const table = canvasTableFor(slug).table();
    expect([table.seats.length, table.zones.length, table.cards.size, tldrawCards(slug).length]).toEqual([1, 6, 1, 1]);
  });

  it("a fifth player gets no seat on either", async () => {
    const slug = slugFor("canvas-full");
    for (let i = 0; i < 4; i++) expect((await join(slug, envelope(slug, "seat.joined", { deckName: "D" }, `seat-${i}`))).status).toBe(201);
    expect((await join(slug, envelope(slug, "seat.joined", { deckName: "D" }, "seat-4"))).status).toBe(409);
    expect(canvasTableFor(slug).table().seats).toHaveLength(4);
  });
});

it("a canvas that breaks doesn't touch tldraw", async () => {
  const slug = slugFor("canvas-breaks");
  await join(slug, envelope(slug, "seat.joined", { deckName: "D" }));
  const table = canvasTableFor(slug);
  table.cardArrives = () => {
    throw new Error("the canvas broke");
  };
  await dispatchSpineEvent(slug, played(slug));
  expect(tldrawCards(slug)).toHaveLength(1);
});

it("a tab connects to its table's canvas", async () => {
  const slug = slugFor("canvas-connect");
  await join(slug, envelope(slug, "seat.joined", { deckName: "D" }));
  const ws = new WebSocket(`ws://localhost:${port}/canvas/${slug}/connect`);
  const heard: any[] = [];
  ws.on("message", (data) => heard.push(JSON.parse(data.toString())));
  ws.on("open", () => ws.send(JSON.stringify({ type: "hello", protocol: 1, client: "tab", dial: 1, seatId: "ann-1" })));
  await vi.waitFor(() => expect(heard[0]).toMatchObject({ type: "welcome", table: { seats: [{ seatId: "ann-1" }] } }));
  expect(getRoomRegistry().get(slug)!.syncTable.activeSessionCount()).toBe(0);
  ws.close();
});
