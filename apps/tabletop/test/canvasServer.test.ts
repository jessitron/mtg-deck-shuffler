import { PRINTED } from "./support/aCard";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { aboveTheLibrary, startCanvasTable, type CanvasTable } from "../src/server/canvas/tableServer";
import { startSpineOutbox, STUCK_AFTER_MS, STUCK_AGAIN_EVERY_MS, type SpineAnswer } from "../src/server/canvas/spineOutbox";
import type { Envelope } from "../src/server/contractValidation";
import { ROOT_CONTEXT } from "@opentelemetry/api";
import { MinimalSocket } from "./sync/minimalSocket";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const bolt = { instanceId: "11111111-1111-4111-8111-111111111111", cardDefinitionId: "22222222-2222-4222-8222-222222222222", cardSource: "scryfall" as const, owner: "ann-1", gameCardIndex: 4, face: "front" as const, faceDown: false, ...PRINTED };

/** A Spine that answers when the test says. */
function aSpine() {
  const told: Array<{ envelope: Envelope<any>; answer: (a: SpineAnswer) => void }> = [];
  return { told, tell: (envelope: Envelope<object>, answer: (a: SpineAnswer) => void) => void told.push({ envelope, answer }) };
}
function aReporter() {
  const lines: string[] = [];
  const at = (level: string) => (message: string) => void lines.push(`${level}: ${message}`);
  return { lines, reports: { info: at("info"), warn: at("warn"), error: at("error") } };
}
const REFUSED: SpineAnswer = { kind: "refused", status: 422, body: "no" };

function aCanvas() {
  const spine = aSpine();
  const { lines, reports } = aReporter();
  const canvas = startCanvasTable({ slug: "kitchen-1a2b3c4d", spine, reports });
  canvas.seatJoins({ seatId: "ann-1", playerName: "Ann", seatIndex: 0 });
  canvas.cardArrives(bolt);
  return { canvas, spine, lines };
}
function sitDown(canvas: CanvasTable, seatId?: string, client = seatId ?? "visitor", dial = 1) {
  const socket = new MinimalSocket();
  canvas.connect(socket);
  socket.say({ type: "hello", protocol: 1, client, dial, seatId });
  return socket;
}
const returnBolt = (n: number, arrival: number) => ({ type: "act", n, action: { kind: "return card", card: bolt.instanceId, arrival } });
const boltOn = (canvas: CanvasTable) => canvas.table().cards.get(bolt.instanceId);

describe("who may act", () => {
  it.each([["a visitor with no seat", undefined], ["someone naming a seat that isn't at this table", "zed-9"]])("%s is refused, and the table and the Spine don't change", (_, seat) => {
    const { canvas, spine } = aCanvas();
    const socket = sitDown(canvas, seat);
    socket.say(returnBolt(1, 1));
    expect(socket.sent.at(-1)).toMatchObject({ type: "refused", n: 1, reason: expect.stringContaining("seated") });
    expect(boltOn(canvas)).toBeDefined();
    expect(spine.told).toEqual([]);
  });

  it("a card the Shuffler can't identify is never taken off the table", () => {
    const { canvas, spine } = aCanvas();
    const commander = { ...bolt, instanceId: "33333333-3333-4333-8333-333333333333", gameCardIndex: null };
    canvas.cardArrives(commander);
    sitDown(canvas, "ann-1").say({ type: "act", n: 1, action: { kind: "return card", card: commander.instanceId, arrival: 1 } });
    expect(canvas.table().cards.has(commander.instanceId)).toBe(true);
    expect(spine.told).toEqual([]);
  });
});

it("an older connection of a tab that arrives late can't take over from the newer one", () => {
  const { canvas } = aCanvas();
  const newer = sitDown(canvas, "ann-1", "tab", 2);
  const older = sitDown(canvas, "ann-1", "tab", 1);
  expect(older.closeCalls).toBe(1);
  newer.say({ type: "ping" });
  expect(newer.sent.at(-1)).toMatchObject({ type: "pong" });
});

it("a tab that goes silent is let go", () => {
  const { canvas } = aCanvas();
  sitDown(canvas, "ann-1");
  vi.advanceTimersByTime(20_000);
  expect(canvas.activeSessionCount()).toBe(0);
});

describe("a return the Spine refuses for good", () => {
  it("puts the card back above its library, as a new arrival", () => {
    const { canvas, spine, lines } = aCanvas();
    sitDown(canvas, "ann-1").say(returnBolt(1, 1));
    expect(boltOn(canvas)).toBeUndefined();
    spine.told[0].answer(REFUSED);
    const library = canvas.table().zones.find((z) => z.kind === "library")!;
    expect(boltOn(canvas)).toMatchObject({ arrival: 2, at: aboveTheLibrary(library) });
    expect(lines).toContainEqual(expect.stringContaining("error: the Spine refused an event for good"));
  });

  it("leaves the card alone when the Shuffler has taken it back since", () => {
    const { canvas, spine } = aCanvas();
    sitDown(canvas, "ann-1").say(returnBolt(1, 1));
    canvas.cardTakenBack(bolt.instanceId);
    spine.told[0].answer(REFUSED);
    expect(boltOn(canvas)).toBeUndefined();
  });

  it("leaves the card alone when it has been played and returned again since", () => {
    const { canvas, spine } = aCanvas();
    const ann = sitDown(canvas, "ann-1");
    ann.say(returnBolt(1, 1));
    canvas.cardArrives(bolt);
    ann.say(returnBolt(2, 2));
    spine.told[0].answer(REFUSED);
    expect(boltOn(canvas)).toBeUndefined();
    spine.told[1].answer({ kind: "heard" });
    expect(boltOn(canvas)).toBeUndefined();
  });
});

describe("the outbox", () => {
  const event = (id: string) => ({ id, tableId: "t", name: "card.moved", initiator: { playerName: "Ann" }, occurredIn: "tabletop", origin: "tabletop.canvas", significance: "physical", schemaVersion: 1, payload: {} }) as Envelope<object>;
  function anOutbox() {
    const spine = aSpine();
    const { lines, reports } = aReporter();
    const outbox = startSpineOutbox(spine, reports, {});
    const settled: string[] = [];
    const add = (id: string) => outbox.add(event(id), ROOT_CONTEXT, (o) => settled.push(`${id} ${o}`));
    return { spine, lines, outbox, settled, add, tries: () => spine.told.map((t) => t.envelope.id) };
  }

  it("tells one event at a time, and tries again under the same id", () => {
    const { spine, settled, add, tries } = anOutbox();
    add("a");
    add("b");
    spine.told[0].answer({ kind: "unreachable", reason: "network_error" });
    vi.advanceTimersByTime(500);
    expect(tries()).toEqual(["a", "a"]);
    spine.told[1].answer({ kind: "heard" });
    expect([tries(), settled]).toEqual([["a", "a", "b"], ["a heard"]]);
  });

  it("goes on to the next event when one is refused", () => {
    const { spine, settled, add, tries } = anOutbox();
    add("a");
    add("b");
    spine.told[0].answer(REFUSED);
    expect([tries(), settled]).toEqual([["a", "b"], ["a refused"]]);
  });

  it("takes an answer that comes after it stopped waiting, once", () => {
    const { spine, outbox, settled, add } = anOutbox();
    add("a");
    vi.advanceTimersByTime(5_500);
    expect(spine.told).toHaveLength(2);
    spine.told[0].answer({ kind: "heard" });
    spine.told[1].answer({ kind: "heard" });
    expect([settled, outbox.waiting()]).toEqual([["a heard"], 0]);
    vi.advanceTimersByTime(20_000);
    expect(spine.told).toHaveLength(2);
  });

  it("warns once, then says loudly that it's stuck, now and then, and says when it's over", () => {
    const { spine, lines, add } = anOutbox();
    add("a");
    vi.advanceTimersByTime(STUCK_AFTER_MS - 10_000);
    expect(lines).toEqual([expect.stringContaining("warn: the Spine didn't take an event")]);
    vi.advanceTimersByTime(20_000);
    expect(lines.filter((l) => l.startsWith("error: events for the Spine are stuck"))).toHaveLength(1);
    vi.advanceTimersByTime(STUCK_AGAIN_EVERY_MS);
    expect(lines.filter((l) => l.startsWith("error"))).toHaveLength(2);
    spine.told.at(-1)!.answer({ kind: "heard" });
    expect(lines.at(-1)).toContain("info: the Spine heard an event after retries");
  });
});
