import { afterEach, expect, it, vi } from "vitest";
import type { AddressInfo } from "node:net";
import { WebSocket, WebSocketServer } from "ws";
import { startSharedTabletopClient, type SharedTabletopClient, type SharedTabletopNetwork } from "../../../src/client/sharedTabletop/tableClient";
import { startSharedTabletop, type SharedTabletopSocket, type SharedTabletop } from "../../../src/server/sharedTabletop/tableServer";
import type { Envelope } from "../../../src/server/contractValidation";
import { RELOAD_CLOSE_CODE } from "../../../src/shared/sharedTabletop/protocol";
import type { Point } from "../../../src/shared/sharedTabletop/table";
import { seatId } from "../tableSetting";
import { arrivingCard, uuidOf } from "./simulatedSharedTabletop";

/** The shared tabletop over real ws. The simulation finds the bugs; this says a ws socket is what the table expects. */
let stop: Array<() => void> = [];
afterEach(() => {
  for (const s of stop.reverse()) s();
  stop = [];
});

function overWs(url: string, sockets: WebSocket[]): SharedTabletopNetwork {
  return {
    dial({ opened, received, closed }) {
      const ws = new WebSocket(url);
      sockets.push(ws);
      ws.on("open", opened);
      ws.on("message", (data) => received(data.toString()));
      ws.on("close", (code) => closed(code));
      ws.on("error", () => {});
      return { send: (text) => ws.readyState === WebSocket.OPEN && ws.send(text), hangUp: () => ws.close() };
    },
  };
}

async function aServer() {
  const heard: Array<Envelope<any>> = [];
  const tabletop = startSharedTabletop({
    slug: "real",
    reports: { info() {}, warn() {}, error() {} },
    spine: {
      tell(envelope, answered) {
        heard.push(envelope);
        answered({ kind: "heard" });
      },
    },
  });
  const wss = new WebSocketServer({ port: 0 });
  wss.on("connection", (ws) => tabletop.connect(ws as unknown as SharedTabletopSocket));
  await new Promise((resolve) => wss.once("listening", resolve));
  stop.push(() => wss.close());
  ["ann", "bo"].forEach((playerName, seatIndex) => tabletop.seatJoins({ seatId: seatId(seatIndex), seatIndex, playerName }));
  tabletop.cardArrives(arrivingCard("s0c0"));
  return { tabletop, heard, url: `ws://localhost:${(wss.address() as AddressInfo).port}` };
}

async function sitDown(url: string, seat: number) {
  const sockets: WebSocket[] = [];
  const client = startSharedTabletopClient({ network: overWs(url, sockets), seatId: seatId(seat) });
  stop.push(() => client.close());
  await vi.waitFor(() => expect(client.isConnected()).toBe(true), 5_000);
  return { client, sockets };
}

const card = uuidOf("s0c0");
const everyoneSees = (tabletop: SharedTabletop, clients: SharedTabletopClient[], at: object | undefined) =>
  vi.waitFor(() => {
    for (const table of [tabletop.table(), ...clients.map((c) => c.table()!)]) expect(table.cards.get(card)?.at).toEqual(at);
  }, 8_000);

function carry({ client }: { client: SharedTabletopClient }, to: Point) {
  client.pointAt(to, { card, arrival: 1, from: client.table()!.cards.get(card)!.at, grab: { x: 0, y: 0 } });
  return client.drop(to);
}

it("a move, a tap, a transform, a turn and a return reach everyone, and the Spine; a dropped connection catches up, its hand empty", async () => {
  const { tabletop, heard, url } = await aServer();
  const ann = await sitDown(url, 0);
  const bo = await sitDown(url, 1);
  const clients = [ann.client, bo.client];
  carry(bo, { x: 300, y: 40 });
  await everyoneSees(tabletop, clients, { x: 300, y: 40 });

  bo.sockets[0].terminate();
  await vi.waitFor(() => expect(bo.client.isConnected()).toBe(false));
  expect(carry(bo, { x: 1, y: 1 })).toBe("lost the connection");
  await vi.waitFor(() => expect(bo.client.isConnected()).toBe(true), 8_000);
  carry(bo, { x: 7, y: 8 });
  await everyoneSees(tabletop, clients, { x: 7, y: 8 });

  ann.client.click(ann.client.table()!.cards.get(card)!);
  await vi.waitFor(() => expect([tabletop.table(), ...clients.map((c) => c.table()!)].map((t) => t.cards.get(card)?.tapped)).toEqual([true, true, true]), 8_000);

  bo.client.choose(bo.client.table()!.cards.get(card)!, { kind: "transform card", card, arrival: 1, face: "back" });
  bo.client.choose(bo.client.table()!.cards.get(card)!, { kind: "turn card over", card, arrival: 1, faceDown: true });
  await vi.waitFor(() => {
    for (const table of [tabletop.table(), ...clients.map((c) => c.table()!)]) expect(table.cards.get(card)).toMatchObject({ face: "back", faceDown: true });
  }, 8_000);

  const library = tabletop.table().zones.find((z) => z.kind === "library" && z.seatId === seatId(0))!;
  const inIt = { x: library.x + 20, y: library.y + 20 };
  carry(ann, inIt);
  await everyoneSees(tabletop, clients, undefined);
  expect(heard.map((e) => `${e.initiator.playerName} ${e.name}`)).toEqual(["bo card.moved", "bo card.moved", "ann card.tapped", "bo card.transformed", "bo card.turned-face-down", "ann card.returned"]);
}, 20_000);

it("an out-of-date tab is told to reload", async () => {
  const { url } = await aServer();
  const ws = new WebSocket(url);
  const closed = new Promise<number>((resolve) => ws.on("close", resolve));
  ws.on("open", () => ws.send(JSON.stringify({ type: "hello", protocol: 0 })));
  expect(await closed).toBe(RELOAD_CLOSE_CODE);
});
