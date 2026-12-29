import { afterAll, beforeAll, expect, it } from "vitest";
import { context, propagation, SpanStatusCode, trace } from "@opentelemetry/api";
import { W3CTraceContextPropagator } from "@opentelemetry/core";
import { BasicTracerProvider, InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { startCanvasTable } from "../src/server/canvas/tableServer";
import { MinimalSocket } from "./sync/minimalSocket";

const exporter = new InMemorySpanExporter();
beforeAll(() => {
  trace.setGlobalTracerProvider(new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] }));
  propagation.setGlobalPropagator(new W3CTraceContextPropagator());
});
afterAll(() => {
  trace.disable();
  propagation.disable();
  context.disable();
});

const bolt = { instanceId: "11111111-1111-4111-8111-111111111111", cardDefinitionId: "22222222-2222-4222-8222-222222222222", cardSource: "scryfall" as const, owner: "ann-1", gameCardIndex: 4, face: "front" as const, faceDown: false };
const TRACE = "0af7651916cd43dd8448eb211c80319c";

it("each action is one span in the player's trace, and the Spine send hangs under it", () => {
  const canvas = startCanvasTable({
    slug: "kitchen-1a2b3c4d",
    spine: { tell: (_envelope, answered) => answered({ kind: "refused", status: 422, body: "no" }) },
    reports: { info() {}, warn() {}, error() {} },
  });
  canvas.seatJoins({ seatId: "ann-1", playerName: "Ann", seatIndex: 0 });
  canvas.cardArrives(bolt);
  const socket = new MinimalSocket();
  canvas.connect(socket);
  const act = (n: number, action: object, traceparent?: string) => socket.say({ type: "act", n, action: { card: bolt.instanceId, arrival: 1, ...action }, traceparent });
  socket.say({ type: "hello", protocol: 1, client: "tab", dial: 1, seatId: "ann-1" });
  act(1, { kind: "return card" }, `00-${TRACE}-b7ad6b7169203331-01`);
  act(2, { kind: "move card", to: { x: 1, y: 2 } }, "nonsense");
  socket.say({ type: "cursor", at: { x: 1, y: 1 } });
  socket.say({ type: "ping" });
  socket.close();

  const spans = exporter.getFinishedSpans();
  const [returned, moved] = spans.filter((s) => s.name === "canvas action");
  const send = spans.filter((s) => s.name !== "canvas action");
  expect(returned.spanContext().traceId).toBe(TRACE);
  expect(returned.attributes).toMatchObject({
    "table.name": "kitchen", "table.slug": "kitchen-1a2b3c4d", "seat.id": "ann-1", "player.name": "Ann", "sync.client_id": "tab", "sync.dial": 1,
    "action.name": "return card", "action.n": 1, "action.outcome": "accepted", "card.instance_id": bolt.instanceId, "event.name": "card.returned",
  });
  expect(moved.attributes).toMatchObject({ "action.outcome": "refused", "action.refused_because": expect.stringContaining("left the table") });
  expect(moved.spanContext().traceId).not.toBe(TRACE);

  expect(send).toHaveLength(1);
  expect(send[0].spanContext().traceId).toBe(TRACE);
  expect(send[0].status.code).toBe(SpanStatusCode.ERROR);
});
