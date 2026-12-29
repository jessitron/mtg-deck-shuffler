import { afterEach, expect, it, vi } from "vitest";
import type { AddressInfo } from "node:net";
import { WebSocket, WebSocketServer } from "ws";
import { startCanvasClient, type CanvasClient, type CanvasNetwork } from "../../../src/client/canvas/tableClient";
import { startCanvasTable, type CanvasSocket, type CanvasTable } from "../../../src/server/canvas/tableServer";
import type { Envelope } from "../../../src/server/contractValidation";
import { RELOAD_CLOSE_CODE } from "../../../src/shared/canvas/protocol";
import { seatId } from "../tableSetting";
import { arrivingCard, uuidOf } from "./simulatedCanvas";

/** The canvas over real ws. The simulation finds the bugs; this says a ws socket is what the table expects. */
let stop: Array<() => void> = [];
afterEach(() => {
  for (const s of stop.reverse()) s();
  stop = [];
});

function overWs(url: string, sockets: WebSocket[]): CanvasNetwork {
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
  const canvas = startCanvasTable({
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
  wss.on("connection", (ws) => canvas.connect(ws as unknown as CanvasSocket));
  await new Promise((resolve) => wss.once("listening", resolve));
  stop.push(() => wss.close());
  ["ann", "bo"].forEach((playerName, seatIndex) => canvas.seatJoins({ seatId: seatId(seatIndex), seatIndex, playerName }));
  canvas.cardArrives(arrivingCard("s0c0"));
  return { canvas, heard, url: `ws://localhost:${(wss.address() as AddressInfo).port}` };
}

async function sitDown(url: string, seat: number) {
  const sockets: WebSocket[] = [];
  const client = startCanvasClient({ network: overWs(url, sockets), seatId: seatId(seat) });
  stop.push(() => client.close());
  await vi.waitFor(() => expect(client.isConnected()).toBe(true), 5_000);
  return { client, sockets };
}

const card = uuidOf("s0c0");
const everyoneSees = (canvas: CanvasTable, clients: CanvasClient[], at: object | undefined) =>
  vi.waitFor(() => {
    for (const table of [canvas.table(), ...clients.map((c) => c.table()!)]) expect(table.cards.get(card)?.at).toEqual(at);
  }, 8_000);

it("a move and a return reach everyone, and the Spine; a dropped connection catches up", async () => {
  const { canvas, heard, url } = await aServer();
  const ann = await sitDown(url, 0);
  const bo = await sitDown(url, 1);
  const clients = [ann.client, bo.client];
  bo.client.drop([{ card, arrival: 1, to: { x: 300, y: 40 } }], { x: 300, y: 40 });
  await everyoneSees(canvas, clients, { x: 300, y: 40 });

  bo.sockets[0].terminate();
  await vi.waitFor(() => expect(bo.client.isConnected()).toBe(false));
  bo.client.drop([{ card, arrival: 1, to: { x: 7, y: 8 } }], { x: 7, y: 8 });
  await everyoneSees(canvas, clients, { x: 7, y: 8 });

  const library = canvas.table().zones.find((z) => z.kind === "library" && z.seatId === seatId(0))!;
  const inIt = { x: library.x + 20, y: library.y + 20 };
  ann.client.drop([{ card, arrival: 1, to: inIt }], inIt);
  await everyoneSees(canvas, clients, undefined);
  expect(heard.map((e) => `${e.initiator.playerName} ${e.name}`)).toEqual(["bo card.moved", "bo card.moved", "ann card.returned"]);
}, 20_000);

it("an out-of-date tab is told to reload", async () => {
  const { url } = await aServer();
  const ws = new WebSocket(url);
  const closed = new Promise<number>((resolve) => ws.on("close", resolve));
  ws.on("open", () => ws.send(JSON.stringify({ type: "hello", protocol: 0 })));
  expect(await closed).toBe(RELOAD_CLOSE_CODE);
});
