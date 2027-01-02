import { PROTOCOL_VERSION } from "../src/shared/sharedTabletop/protocol";
import { PRINTED } from "./support/aCard";
import { afterAll, beforeAll, expect, it, onTestFinished, vi } from "vitest";
import { context, propagation, ROOT_CONTEXT, SpanStatusCode, trace, type Context, type ContextManager } from "@opentelemetry/api";
import { W3CTraceContextPropagator } from "@opentelemetry/core";
import { BasicTracerProvider, InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { startSharedTabletop, type SharedTabletop } from "../src/server/sharedTabletop/tableServer";
import { graveyardBounds } from "../src/server/cardLayout";
import { MinimalSocket } from "./sync/minimalSocket";

/** Holds the active context for as long as a synchronous call runs. */
class SynchronousContext implements ContextManager {
  private now: Context = ROOT_CONTEXT;
  active = () => this.now;
  with(next: Context, fn: any, self?: any, ...args: any[]) {
    const before = this.now;
    this.now = next;
    try {
      return fn.apply(self, args);
    } finally {
      this.now = before;
    }
  }
  bind = <T>(_context: Context, target: T) => target;
  enable = () => this;
  disable = () => this;
}

const exporter = new InMemorySpanExporter();
beforeAll(() => {
  context.setGlobalContextManager(new SynchronousContext());
  trace.setGlobalTracerProvider(new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] }));
  propagation.setGlobalPropagator(new W3CTraceContextPropagator());
});
afterAll(() => {
  trace.disable();
  propagation.disable();
  context.disable();
});

const bolt = { instanceId: "11111111-1111-4111-8111-111111111111", cardDefinitionId: "22222222-2222-4222-8222-222222222222", cardSource: "scryfall" as const, owner: "ann-1", gameCardIndex: 4, face: "front" as const, faceDown: false, ...PRINTED };
const pickUp = (tabletop: SharedTabletop, card = bolt.instanceId) => ({ type: "cursor", at: { x: 1, y: 1 }, holding: { card, arrival: 1, from: tabletop.table().cards.get(card)!.at, grab: { x: 0, y: 0 } } });
const TRACE = "0af7651916cd43dd8448eb211c80319c";

it("each action is one span in the player's trace, and the Spine send and the logs hang under it", () => {
  const logs: Array<{ message: string; spanId?: string }> = [];
  const report = (message: string) => void logs.push({ message, spanId: trace.getActiveSpan()?.spanContext().spanId });
  const tabletop = startSharedTabletop({
    slug: "kitchen-1a2b3c4d",
    spine: { tell: (_envelope, answered) => answered({ kind: "refused", status: 422, body: "no" }) },
    reports: { info: report, warn: report, error: report },
  });
  tabletop.seatJoins({ seatId: "ann-1", playerName: "Ann", seatIndex: 0 });
  tabletop.cardArrives(bolt);
  const socket = new MinimalSocket();
  tabletop.connect(socket);
  const act = (n: number, action: object, traceparent?: string) => socket.say({ type: "act", n, action: { card: bolt.instanceId, arrival: 1, ...action }, traceparent });
  socket.say({ type: "hello", protocol: PROTOCOL_VERSION, client: "tab", dial: 1, seatId: "ann-1" });
  socket.say(pickUp(tabletop));
  act(1, { kind: "return card", to: { x: 0, y: 0 } }, `00-${TRACE}-b7ad6b7169203331-01`);
  act(2, { kind: "move card", to: { x: 1, y: 2 }, pointer: { x: 1, y: 2 } }, "nonsense");
  socket.say({ type: "cursor", at: { x: 1, y: 1 } });
  socket.say({ type: "ping" });
  socket.close();

  const spans = exporter.getFinishedSpans();
  const [returned, moved] = spans.filter((s) => s.name === "shared tabletop action");
  const send = spans.filter((s) => s.name !== "shared tabletop action");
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

  const logged = (message: string) => logs.find((l) => l.message.startsWith(message))?.spanId;
  expect(logged("the Spine refused an event for good")).toBe(send[0].spanContext().spanId);
  expect(logged("refused a player's action")).toBe(moved.spanContext().spanId);
});

it("an action on a card in another player's hand is refused, and says whose", () => {
  exporter.reset();
  const tabletop = startSharedTabletop({ slug: "kitchen-1a2b3c4d", spine: { tell() {} }, reports: { info() {}, warn() {}, error() {} } });
  const [ann, bo] = ["ann-1", "bo-1"].map((seatId, seatIndex) => {
    tabletop.seatJoins({ seatId, playerName: seatId, seatIndex });
    const socket = new MinimalSocket();
    tabletop.connect(socket);
    socket.say({ type: "hello", protocol: PROTOCOL_VERSION, client: seatId, dial: 1, seatId });
    return socket;
  });
  tabletop.cardArrives(bolt);
  ann.say(pickUp(tabletop));
  for (const socket of [bo, ann]) socket.say({ type: "act", n: 1, action: { kind: "move card", card: bolt.instanceId, arrival: 1, to: { x: 1, y: 1 }, pointer: { x: 1, y: 1 } } });
  for (const socket of [bo, ann]) socket.close();
  const [bos, anns] = exporter.getFinishedSpans().filter((s) => s.name === "shared tabletop action").map((s) => s.attributes);
  expect(bos).toMatchObject({ "card.in_another_hand": true, "card.holder.session_id": "session-1", "card.holder.name": "ann-1", "card.holder.held_ms": expect.any(Number), "action.outcome": "refused", "action.refused_because": "another player holds that card" });
  expect(bos.error).toBeUndefined();
  expect(anns).toMatchObject({ "card.in_another_hand": false, "action.outcome": "accepted" });
  expect(anns["card.holder.name"]).toBeUndefined();
});

it("an action says how much waits for the Spine; being behind, and catching up, are logged in the trace of what waited", () => {
  vi.useFakeTimers();
  onTestFinished(() => void vi.useRealTimers());
  exporter.reset();
  const logs: Array<{ message: string; attributes: object; traceId?: string }> = [];
  const report = (message: string, attributes: object = {}) => void logs.push({ message, attributes, traceId: trace.getActiveSpan()?.spanContext().traceId });
  const answers: Array<() => void> = [];
  const tabletop = startSharedTabletop({ slug: "kitchen-1a2b3c4d", spine: { tell: (_, answered) => void answers.push(() => answered({ kind: "heard" })) }, reports: { info: report, warn: report, error: report } });
  tabletop.seatJoins({ seatId: "ann-1", playerName: "Ann", seatIndex: 0 });
  tabletop.cardArrives(bolt);
  const socket = new MinimalSocket();
  tabletop.connect(socket);
  socket.say({ type: "hello", protocol: PROTOCOL_VERSION, client: "tab", dial: 1, seatId: "ann-1" });
  const act = (n: number, action: object, traceparent?: string) => socket.say({ type: "act", n, action: { card: bolt.instanceId, arrival: 1, ...action }, traceparent });
  socket.say(pickUp(tabletop));
  act(1, { kind: "return card", to: { x: 0, y: 0 } }, `00-${TRACE}-b7ad6b7169203331-01`);
  vi.advanceTimersByTime(4_000);
  act(2, { kind: "tap card", tapped: true });
  vi.advanceTimersByTime(6_000);
  answers.at(-1)!();
  const spans = exporter.getFinishedSpans().filter((s) => s.name === "shared tabletop action").map((s) => s.attributes);
  expect(spans[0]).toMatchObject({ "card.departing": false, "outbox.depth": 0, "spine.behind": false });
  expect(spans[1]).toMatchObject({ "card.departing": true, "outbox.depth": 1, "spine.behind": true, "action.outcome": "refused" });
  const [behind, caughtUp] = logs.filter((l) => l.message.startsWith("told the players"));
  expect(behind).toMatchObject({ traceId: TRACE, attributes: { "table.slug": "kitchen-1a2b3c4d", "event.name": "card.returned", "event.id": expect.any(String), "outbox.depth": 1, "outbox.oldest_wait_ms": 4_000 } });
  expect(caughtUp).toMatchObject({ traceId: TRACE, attributes: { "table.slug": "kitchen-1a2b3c4d", "spine.behind_ms": 10_000 } });
});

it("a move says which zones it went between, and whether the card's middle lies in another", () => {
  exporter.reset();
  const tabletop = startSharedTabletop({ slug: "kitchen-1a2b3c4d", spine: { tell() {} }, reports: { info() {}, warn() {}, error() {} } });
  tabletop.seatJoins({ seatId: "ann-1", playerName: "Ann", seatIndex: 0 });
  tabletop.cardArrives(bolt);
  const socket = new MinimalSocket();
  tabletop.connect(socket);
  socket.say({ type: "hello", protocol: PROTOCOL_VERSION, client: "tab", dial: 1, seatId: "ann-1" });
  const { x, y } = graveyardBounds(0);
  const move = (n: number, to: object, pointer: object) => {
    socket.say(pickUp(tabletop));
    socket.say({ type: "act", n, action: { kind: "move card", card: bolt.instanceId, arrival: 1, to, pointer } });
  };
  move(1, { x: x - 70, y: y + 5 }, { x: x + 5, y: y + 5 });
  move(2, { x: 0, y: 0 }, { x: 0, y: 0 });
  socket.close();
  expect(exporter.getFinishedSpans().filter((s) => s.name === "shared tabletop action").map(({ attributes: a }) => [a["card.zone.from"], a["card.zone.to"], a["card.middle_elsewhere"]])).toEqual([
    ["stack", "graveyard", true],
    ["graveyard", "bare table", false],
  ]);
});

it("a move says whether the card was tapped, and whether that ended; the Spine hears only the move", () => {
  exporter.reset();
  const told: string[] = [];
  const tabletop = startSharedTabletop({ slug: "kitchen-1a2b3c4d", spine: { tell: ({ name }, answered) => (told.push(name), answered({ kind: "heard" })) }, reports: { info() {}, warn() {}, error() {} } });
  tabletop.seatJoins({ seatId: "ann-1", playerName: "Ann", seatIndex: 0 });
  tabletop.cardArrives(bolt);
  const socket = new MinimalSocket();
  tabletop.connect(socket);
  socket.say({ type: "hello", protocol: PROTOCOL_VERSION, client: "tab", dial: 1, seatId: "ann-1" });
  const { x, y } = graveyardBounds(0);
  const act = (n: number, action: object) => socket.say({ type: "act", n, action: { card: bolt.instanceId, arrival: 1, ...action } });
  const move = (n: number, to: { x: number; y: number }) => {
    socket.say(pickUp(tabletop));
    act(n, { kind: "move card", to, pointer: to });
  };
  act(1, { kind: "tap card", tapped: true });
  move(2, { x: x + 100, y: y + 150 });
  act(3, { kind: "tap card", tapped: true });
  move(4, { x: x + 120, y: y + 150 });
  act(5, { kind: "tap card", tapped: false });
  move(6, { x: 0, y: 0 });
  socket.close();
  const moves = exporter.getFinishedSpans().filter((s) => s.attributes["action.name"] === "move card");
  expect(moves.map(({ attributes: a }) => [a["card.tapped"], a["card.turned_upright"]])).toEqual([[true, true], [true, false], [false, false]]);
  expect(told).toEqual(["card.tapped", "card.moved", "card.tapped", "card.moved", "card.untapped", "card.moved"]);
});

it("a refused card says in the action's trace which place it took, and whether they were all taken", () => {
  exporter.reset();
  const logs: Array<{ message: string; attributes: any; traceId?: string }> = [];
  const report = (message: string, attributes?: object) => void logs.push({ message, attributes, traceId: trace.getActiveSpan()?.spanContext().traceId });
  const tabletop = startSharedTabletop({ slug: "kitchen-1a2b3c4d", spine: { tell: (_envelope, answered) => answered({ kind: "refused", status: 422, body: "no" }) }, reports: { info: report, warn: report, error: report } });
  tabletop.seatJoins({ seatId: "ann-1", playerName: "Ann", seatIndex: 0 });
  const socket = new MinimalSocket();
  tabletop.connect(socket);
  socket.say({ type: "hello", protocol: PROTOCOL_VERSION, client: "tab", dial: 1, seatId: "ann-1" });
  for (let n = 1; n <= 11; n++) {
    const card = `44444444-4444-4444-8444-${String(n).padStart(12, "0")}`;
    tabletop.cardArrives({ ...bolt, instanceId: card });
    socket.say(pickUp(tabletop, card));
    socket.say({ type: "act", n, action: { kind: "return card", card, arrival: 1, to: { x: 0, y: 0 } }, traceparent: `00-${TRACE}-b7ad6b7169203331-01` });
  }
  socket.close();
  const putBack = logs.filter(({ message }) => message === "put a refused card back on the table");
  expect(putBack.map(({ attributes: a }) => [a["refused_return.place"], a["refused_return.all_places_taken"]])).toEqual([...Array.from({ length: 10 }, (_, i) => [i + 1, false]), [1, true]]);
  expect(putBack[0]).toMatchObject({ traceId: TRACE, attributes: { "table.slug": "kitchen-1a2b3c4d", "card.instance_id": expect.any(String), "card.arrival": 2, "card.owner": "ann-1", "event.id": expect.any(String) } });
});

it("a tap says which way and where; one that changes nothing says so, without a warning", () => {
  exporter.reset();
  const logs: string[] = [];
  const report = (message: string) => void logs.push(message);
  const tabletop = startSharedTabletop({ slug: "kitchen-1a2b3c4d", spine: { tell() {} }, reports: { info: report, warn: report, error: report } });
  tabletop.seatJoins({ seatId: "ann-1", playerName: "Ann", seatIndex: 0 });
  tabletop.cardArrives(bolt);
  const socket = new MinimalSocket();
  tabletop.connect(socket);
  socket.say({ type: "hello", protocol: PROTOCOL_VERSION, client: "tab", dial: 1, seatId: "ann-1" });
  const act = (n: number, action: object) => socket.say({ type: "act", n, action: { card: bolt.instanceId, arrival: 1, ...action } });
  act(1, { kind: "tap card", tapped: true });
  act(2, { kind: "tap card", tapped: true });
  act(3, { kind: "bring card to front" });
  socket.close();
  const spans = exporter.getFinishedSpans().filter((s) => s.name === "shared tabletop action").map((s) => s.attributes);
  expect(spans[0]).toMatchObject({ "action.outcome": "accepted", "event.name": "card.tapped", "card.tapped": true, "card.zone": "stack" });
  expect(spans[1]).toMatchObject({ "action.outcome": "no change", "action.refused_because": expect.stringContaining("tapped already"), "card.tapped": true, "card.zone": "stack" });
  expect(spans[2]).toMatchObject({ "action.outcome": "no change", "card.zone": "stack" });
  expect([spans[1]["event.name"], spans[2]["card.tapped"], logs]).toEqual([undefined, undefined, []]);
});

it("a transform and a turn say which side is up and whether the card is face down, done or not", () => {
  exporter.reset();
  const logs: string[] = [];
  const report = (message: string) => void logs.push(message);
  const tabletop = startSharedTabletop({ slug: "kitchen-1a2b3c4d", spine: { tell() {} }, reports: { info: report, warn: report, error: report } });
  tabletop.seatJoins({ seatId: "ann-1", playerName: "Ann", seatIndex: 0 });
  const delver = { ...bolt, backImageUrl: "https://example.com/back.jpg" };
  const oneFaced = { ...bolt, instanceId: "33333333-3333-4333-8333-333333333333" };
  for (const card of [delver, oneFaced]) tabletop.cardArrives(card);
  const socket = new MinimalSocket();
  tabletop.connect(socket);
  socket.say({ type: "hello", protocol: PROTOCOL_VERSION, client: "tab", dial: 1, seatId: "ann-1" });
  const act = (n: number, action: object) => socket.say({ type: "act", n, action: { card: bolt.instanceId, arrival: 1, ...action } });
  act(1, { kind: "transform card", face: "back" });
  act(2, { kind: "turn card over", faceDown: true });
  act(3, { kind: "transform card", face: "front" });
  act(4, { kind: "transform card", face: "back", card: oneFaced.instanceId });
  socket.close();
  const spans = exporter.getFinishedSpans().filter((s) => s.name === "shared tabletop action").map((s) => s.attributes);
  expect(spans[0]).toMatchObject({ "action.outcome": "accepted", "event.name": "card.transformed", "card.face": "back", "card.face_down": false, "card.has_printed_back": true, "card.zone": "stack" });
  expect(spans[1]).toMatchObject({ "action.outcome": "accepted", "event.name": "card.turned-face-down", "card.face": "back", "card.face_down": true });
  expect(spans[2]).toMatchObject({ "action.outcome": "no change", "action.refused_because": "that card is face down", "card.face_down": true, "card.has_printed_back": true });
  expect(spans[3]).toMatchObject({ "action.outcome": "no change", "action.refused_because": "that card has no printed back", "card.face_down": false, "card.has_printed_back": false, "card.zone": "stack" });
  expect(spans.map((s) => s.error)).toEqual([undefined, undefined, undefined, undefined]);
  expect(logs).toEqual([]);
});

it("an event the contract refuses marks the action's span", () => {
  exporter.reset();
  const tabletop = startSharedTabletop({ slug: "kitchen-1a2b3c4d", spine: { tell() {} }, reports: { info() {}, warn() {}, error() {} } });
  tabletop.seatJoins({ seatId: "ann-1", playerName: "Ann", seatIndex: 0 });
  tabletop.cardArrives({ ...bolt, cardDefinitionId: "not-a-uuid" });
  const socket = new MinimalSocket();
  tabletop.connect(socket);
  socket.say({ type: "hello", protocol: PROTOCOL_VERSION, client: "tab", dial: 1, seatId: "ann-1" });
  socket.say(pickUp(tabletop));
  socket.say({ type: "act", n: 1, action: { kind: "return card", card: bolt.instanceId, arrival: 1, to: { x: 0, y: 0 } } });
  socket.close();
  expect(exporter.getFinishedSpans().map((s) => s.attributes)).toEqual([expect.objectContaining({ error: true, "contract.error": expect.any(String), "action.outcome": "refused" })]);
  expect(tabletop.table().cards.has(bolt.instanceId)).toBe(true);
});
