import { PROTOCOL_VERSION } from "../src/shared/sharedTabletop/protocol";
import { PRINTED } from "./support/aCard";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { placesNearTheLibrary, startSharedTabletop, type SharedTabletop } from "../src/server/sharedTabletop/tableServer";
import { startSpineOutbox, STUCK_AFTER_MS, STUCK_AGAIN_EVERY_MS, type SpineAnswer } from "../src/server/sharedTabletop/spineOutbox";
import type { Envelope } from "../src/server/contractValidation";
import type { Point } from "../src/shared/sharedTabletop/table";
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

function aSharedTabletop() {
  const spine = aSpine();
  const { lines, reports } = aReporter();
  const tabletop = startSharedTabletop({ slug: "kitchen-1a2b3c4d", spine, reports });
  tabletop.seatJoins({ seatId: "ann-1", playerName: "Ann", seatIndex: 0 });
  tabletop.cardArrives(bolt);
  return { tabletop, spine, lines };
}
function sitDown(tabletop: SharedTabletop, seatId?: string, client = seatId ?? "visitor", dial = 1) {
  const socket = new MinimalSocket();
  tabletop.connect(socket);
  socket.say({ type: "hello", protocol: PROTOCOL_VERSION, client, dial, seatId });
  return socket;
}
/** The player picks the card up, and then lets go of it. */
function drops(tabletop: SharedTabletop, socket: MinimalSocket, act: { type: string; n: number; action: any }) {
  const { card, arrival } = act.action;
  socket.say({ type: "cursor", at: LET_GO, holding: { card, arrival, from: tabletop.table().cards.get(card)?.at ?? LET_GO, grab: { x: 0, y: 0 } } });
  socket.say(act);
}
const LET_GO = { x: 12, y: 34 };
const returnBolt = (n: number, arrival: number) => ({ type: "act", n, action: { kind: "return card", card: bolt.instanceId, arrival, to: LET_GO } });
const boltOn = (tabletop: SharedTabletop) => tabletop.table().cards.get(bolt.instanceId);

describe("who may act", () => {
  it.each([["a visitor with no seat", undefined], ["someone naming a seat that isn't at this table", "zed-9"]])("%s is refused, and the table and the Spine don't change", (_, seat) => {
    const { tabletop, spine } = aSharedTabletop();
    const socket = sitDown(tabletop, seat);
    socket.say(returnBolt(1, 1));
    expect(socket.sent.at(-1)).toMatchObject({ type: "refused", n: 1, reason: expect.stringContaining("seated") });
    expect(boltOn(tabletop)).toBeDefined();
    expect(spine.told).toEqual([]);
  });

  it("a card the Shuffler can't identify is never taken off the table", () => {
    const { tabletop, spine } = aSharedTabletop();
    const commander = { ...bolt, instanceId: "33333333-3333-4333-8333-333333333333", gameCardIndex: null };
    tabletop.cardArrives(commander);
    drops(tabletop, sitDown(tabletop, "ann-1"), { type: "act", n: 1, action: { kind: "return card", card: commander.instanceId, arrival: 1, to: LET_GO } });
    expect(tabletop.table().cards.has(commander.instanceId)).toBe(true);
    expect(spine.told).toEqual([]);
  });
});

describe("a card in a player's hand", () => {
  const holding = { card: bolt.instanceId, arrival: 1, from: boltOn(aSharedTabletop().tabletop)!.at, grab: { x: 5, y: -6 } };
  const point = (held?: object, x = 1) => ({ type: "cursor", at: { x, y: 2 }, holding: held });
  /** What a watcher last heard of someone's cursor. */
  const seen = (watcher: MinimalSocket) => (watcher.sent as any[]).filter((m) => m.type === "cursor").at(-1);
  function twoAndAWatcher() {
    const { tabletop, spine } = aSharedTabletop();
    tabletop.seatJoins({ seatId: "bo-1", playerName: "Bo", seatIndex: 1 });
    return { tabletop, spine, ann: sitDown(tabletop, "ann-1"), bo: sitDown(tabletop, "bo-1"), watcher: sitDown(tabletop) };
  }

  it("shows to the others, and to whoever joins, and changes neither the table nor the Spine", () => {
    const { tabletop, spine, ann, watcher } = twoAndAWatcher();
    const before = tabletop.table();
    ann.say(point(holding));
    expect(seen(watcher)).toMatchObject({ name: "Ann", at: { x: 1, y: 2 }, holding });
    expect(sitDown(tabletop, undefined, "late").sent.at(-1)).toMatchObject({ type: "welcome", cursors: [expect.objectContaining({ name: "Ann", holding })] });
    expect([tabletop.table(), spine.told]).toEqual([before, []]);
  });

  it("is the first one's who picked it up, until they let go", () => {
    const { ann, bo, watcher } = twoAndAWatcher();
    ann.say(point(holding));
    bo.say(point(holding, 50));
    expect(seen(watcher)).toMatchObject({ name: "Bo", at: { x: 50, y: 2 } });
    expect(seen(watcher).holding).toBeUndefined();
    ann.say(point());
    bo.say(point(holding, 51));
    expect(seen(watcher)).toMatchObject({ name: "Bo", holding });
  });

  const act = (n: number, action: object) => ({ type: "act", n, action: { card: bolt.instanceId, arrival: 1, ...action } });
  const ACTIONS = [
    { kind: "move card", to: { x: 9, y: 9 }, pointer: { x: 9, y: 9 } },
    { kind: "return card", to: LET_GO },
    { kind: "tap card", tapped: true },
    { kind: "turn card over", faceDown: true },
    { kind: "bring card to front" },
  ];

  it.each(ACTIONS)("is theirs: nobody else can $kind, and they still can", (action) => {
    const { tabletop, spine, ann, bo } = twoAndAWatcher();
    tabletop.cardArrives({ ...bolt, instanceId: "44444444-4444-4444-8444-444444444444" });
    const before = tabletop.table();
    ann.say(point(holding));
    bo.say(act(1, action));
    expect(bo.sent.at(-1)).toMatchObject({ type: "refused", n: 1, reason: expect.stringContaining("another player holds") });
    expect([tabletop.table(), spine.told]).toEqual([before, []]);
    ann.say(act(1, action));
    expect(spine.told).toHaveLength(1);
  });

  it.each<[string, (ann: MinimalSocket, tabletop: SharedTabletop) => void]>([
    ["lets go", (ann) => ann.say(point())],
    ["picks up another card", (ann) => ann.say(point({ ...holding, card: "another" }))],
    ["drops it", (ann) => ann.say(act(1, { kind: "move card", to: { x: 7, y: 7 }, pointer: { x: 7, y: 7 } }))],
    ["hangs up", (ann) => ann.hangUp()],
    ["dials again and lets go", (_, tabletop) => sitDown(tabletop, "ann-1", "ann-1", 2).say(point())],
    ["says something the table can't read", (ann) => ann.say({ type: "nonsense" })],
    ["goes silent for 20 s", () => void vi.advanceTimersByTime(20_000)],
  ])("is never stuck: once its holder %s, another can act on it", (_, ends) => {
    const { tabletop, ann } = twoAndAWatcher();
    ann.say(point(holding));
    ends(ann, tabletop);
    sitDown(tabletop, "bo-1", "bo-2").say(act(1, { kind: "tap card", tapped: true }));
    expect(boltOn(tabletop)).toMatchObject({ tapped: true });
  });

  it("goes when the Shuffler takes it back, whoever holds it", () => {
    const { tabletop, ann, watcher } = twoAndAWatcher();
    ann.say(point(holding));
    expect(tabletop.cardTakenBack(bolt.instanceId)).toBe(true);
    ann.say(point(holding, 2));
    expect([boltOn(tabletop), seen(watcher).holding]).toEqual([undefined, undefined]);
  });

  it("dropped by a player who was away is refused when another has it by then", () => {
    const { tabletop, ann, bo } = twoAndAWatcher();
    ann.say(point(holding));
    ann.hangUp();
    bo.say(point(holding));
    const back = sitDown(tabletop, "ann-1", "ann-1", 2);
    back.say(act(1, { kind: "move card", to: { x: 9, y: 9 }, pointer: { x: 9, y: 9 } }));
    expect(back.sent.at(-1)).toMatchObject({ type: "refused", n: 1 });
    expect(boltOn(tabletop)!.at).toEqual(holding.from);
  });

  it.each([ACTIONS[0], ACTIONS[1]])("can't be dropped once the table has ended the hold: $kind", (action) => {
    const { tabletop, spine, ann } = twoAndAWatcher();
    ann.say(act(1, action));
    expect(ann.sent.at(-1), "never picked up").toMatchObject({ type: "refused", n: 1, reason: expect.stringContaining("isn't in your hand") });
    ann.say(point(holding));
    ann.hangUp();
    const back = sitDown(tabletop, "ann-1", "ann-1", 2);
    back.say(act(2, action));
    expect(back.sent.at(-1)).toMatchObject({ type: "refused", n: 2, reason: expect.stringContaining("isn't in your hand") });
    expect([boltOn(tabletop)!.at, spine.told]).toEqual([holding.from, []]);
  });

  it("stays there when its holder dials again before the table noticed the old connection die, and nobody sees it go back", () => {
    const { tabletop, ann, bo, watcher } = twoAndAWatcher();
    ann.say(point(holding));
    const before = watcher.sent.length;
    const back = sitDown(tabletop, "ann-1", "ann-1", 2);
    expect(ann.closeCalls).toBe(1);
    expect((watcher.sent.slice(before) as any[]).map((m) => [m.type, m.holding?.card]), "the new hand, then the old one goes").toEqual([["cursor", bolt.instanceId], ["gone", undefined]]);
    bo.say(act(1, { kind: "tap card", tapped: true }));
    expect(bo.sent.at(-1)).toMatchObject({ type: "refused" });
    back.say(act(1, { kind: "move card", to: { x: 9, y: 9 }, pointer: { x: 9, y: 9 } }));
    expect(boltOn(tabletop)!.at).toEqual({ x: 9, y: 9 });
  });

  it("is in nobody's when someone moved it before the table heard of the hold", () => {
    const { tabletop, ann, bo, watcher } = twoAndAWatcher();
    drops(tabletop, bo, act(1, { kind: "move card", to: { x: 9, y: 9 }, pointer: { x: 9, y: 9 } }));
    bo.say(point());
    ann.say(point(holding, 2));
    expect(seen(watcher)).toMatchObject({ name: "Ann", at: { x: 2, y: 2 } });
    expect(seen(watcher).holding).toBeUndefined();
    bo.say(point({ ...holding, from: { x: 9, y: 9 } }));
    expect(seen(watcher)).toMatchObject({ name: "Bo", holding: { from: { x: 9, y: 9 } } });
  });

  it.each([
    ["a visitor", undefined, holding],
    ["an earlier arrival", "ann-1", { ...holding, arrival: 7 }],
    ["a card that isn't here", "ann-1", { ...holding, card: "nothing" }],
  ])("%s holds nothing", (_, seat, held) => {
    const { tabletop, watcher } = twoAndAWatcher();
    sitDown(tabletop, seat, "another").say(point(held));
    expect(seen(watcher).at).toEqual({ x: 1, y: 2 });
    expect(seen(watcher).holding).toBeUndefined();
  });
});

it("an older connection of a tab that arrives late can't take over from the newer one", () => {
  const { tabletop } = aSharedTabletop();
  const newer = sitDown(tabletop, "ann-1", "tab", 2);
  const older = sitDown(tabletop, "ann-1", "tab", 1);
  expect(older.closeCalls).toBe(1);
  newer.say({ type: "ping" });
  expect(newer.sent.at(-1)).toMatchObject({ type: "pong" });
});

it("a tab that goes silent is let go", () => {
  const { tabletop } = aSharedTabletop();
  sitDown(tabletop, "ann-1");
  vi.advanceTimersByTime(20_000);
  expect(tabletop.activeSessionCount()).toBe(0);
});

describe("a tap", () => {
  const act = (n: number, action: object) => ({ type: "act", n, action: { card: bolt.instanceId, arrival: 1, ...action } });
  const tap = (n: number, tapped = true) => act(n, { kind: "tap card", tapped });
  const names = (spine: ReturnType<typeof aSpine>) => spine.told.map((t) => `${t.envelope.initiator.playerName} ${t.envelope.name}`);
  const heard = () => ({ kind: "heard" }) as const;

  it("by two players who click at once leaves the card tapped, and the Spine hears one", () => {
    const { tabletop, spine, lines } = aSharedTabletop();
    tabletop.seatJoins({ seatId: "bo-1", playerName: "Bo", seatIndex: 1 });
    const [ann, bo] = [sitDown(tabletop, "ann-1"), sitDown(tabletop, "bo-1")];
    ann.say(tap(1));
    bo.say(tap(1));
    expect(boltOn(tabletop)).toMatchObject({ tapped: true });
    expect(bo.sent.at(-1)).toMatchObject({ type: "refused", n: 1, reason: expect.stringContaining("tapped already") });
    expect([names(spine), lines]).toEqual([["Ann card.tapped"], []]);
    spine.told[0].answer(heard());
    bo.say(tap(2, false));
    expect(names(spine)).toEqual(["Ann card.tapped", "Bo card.untapped"]);
  });

  it("sent again after a reconnect doesn't undo what happened since", () => {
    const { tabletop } = aSharedTabletop();
    tabletop.seatJoins({ seatId: "bo-1", playerName: "Bo", seatIndex: 1 });
    sitDown(tabletop, "ann-1", "tab", 1).say(tap(1));
    sitDown(tabletop, "bo-1").say(tap(1, false));
    sitDown(tabletop, "ann-1", "tab", 2).say(tap(1));
    expect(boltOn(tabletop)).toMatchObject({ tapped: false });
  });

  it("goes with the card: one that comes again is untapped, and one whose return failed is as it was", () => {
    const { tabletop, spine } = aSharedTabletop();
    const ann = sitDown(tabletop, "ann-1");
    ann.say(tap(1));
    spine.told[0].answer(heard());
    drops(tabletop, ann, returnBolt(2, 1));
    spine.told[1].answer(REFUSED);
    expect(boltOn(tabletop)).toMatchObject({ arrival: 2, tapped: true });
    drops(tabletop, ann, returnBolt(3, 2));
    tabletop.cardArrives(bolt);
    expect(boltOn(tabletop)).toMatchObject({ arrival: 3, tapped: false });
  });

  it("a card in front already stays there, and the Spine hears nothing", () => {
    const { tabletop, spine } = aSharedTabletop();
    const ann = sitDown(tabletop, "ann-1");
    ann.say(act(1, { kind: "bring card to front" }));
    expect(ann.sent.at(-1)).toMatchObject({ type: "refused", n: 1, reason: expect.stringContaining("in front already") });
    expect(spine.told).toEqual([]);
  });
});

describe("a transform, and a card turned over", () => {
  const delver = { ...bolt, backImageUrl: "https://example.com/back.jpg" };
  const act = (n: number, action: object) => ({ type: "act", n, action: { card: bolt.instanceId, arrival: 1, ...action } });
  const transform = (n: number, face: string, arrival = 1) => act(n, { kind: "transform card", face, arrival });
  const turn = (n: number, faceDown: boolean) => act(n, { kind: "turn card over", faceDown });
  function aTableWith(card: typeof bolt | typeof delver) {
    const spine = aSpine();
    const { lines, reports } = aReporter();
    const tabletop = startSharedTabletop({ slug: "kitchen-1a2b3c4d", spine, reports });
    ["Ann", "Bo"].forEach((playerName, seatIndex) => tabletop.seatJoins({ seatId: `${playerName.toLowerCase()}-1`, playerName, seatIndex }));
    tabletop.cardArrives(card);
    return { tabletop, spine, lines, ann: sitDown(tabletop, "ann-1"), bo: sitDown(tabletop, "bo-1") };
  }
  /** Each event is heard as soon as it's told. */
  const heard = (spine: ReturnType<typeof aSpine>) => {
    for (let i = 0; i < spine.told.length; i++) spine.told[i].answer({ kind: "heard" });
    return spine.told.map(({ envelope: e }) => `${e.initiator.playerName} ${e.name}${e.payload.face ? ` ${e.payload.face}` : ""}`);
  };

  it("by any player changes it for everyone, and the Spine hears who did it", () => {
    const { tabletop, spine, lines, ann, bo } = aTableWith(delver);
    bo.say(transform(1, "back"));
    ann.say(turn(1, true));
    expect(boltOn(tabletop)).toMatchObject({ face: "back", faceDown: true });
    ann.say(turn(2, false));
    ann.say(transform(3, "front"));
    expect(boltOn(tabletop)).toMatchObject({ face: "front", faceDown: false });
    expect(heard(spine)).toEqual(["Bo card.transformed back", "Ann card.turned-face-down", "Ann card.turned-face-up back", "Ann card.transformed front"]);
    expect(lines).toEqual([]);
  });

  it("a transform that comes just after someone turned the card face down is refused, and the card keeps its side", () => {
    const { tabletop, spine, lines, ann, bo } = aTableWith(delver);
    ann.say(turn(1, true));
    bo.say(transform(1, "back"));
    expect(bo.sent.at(-1)).toMatchObject({ type: "refused", n: 1, reason: "that card is face down" });
    expect(boltOn(tabletop)).toMatchObject({ face: "front", faceDown: true });
    expect([heard(spine), lines]).toEqual([["Ann card.turned-face-down"], []]);
  });

  it("by two players at once happens once, and the Spine hears one", () => {
    const { tabletop, spine, lines, ann, bo } = aTableWith(delver);
    for (const socket of [ann, bo]) {
      socket.say(transform(1, "back"));
      socket.say(turn(2, true));
    }
    expect(boltOn(tabletop)).toMatchObject({ face: "back", faceDown: true });
    expect(bo.sent.at(-1)).toMatchObject({ type: "refused", n: 2, reason: expect.stringContaining("face down already") });
    expect([heard(spine), lines]).toEqual([["Ann card.transformed back", "Ann card.turned-face-down"], []]);
  });

  it("a card with no printed back is refused a transform, and can be turned face down", () => {
    const { tabletop, spine, ann } = aTableWith(bolt);
    ann.say(transform(1, "back"));
    expect(ann.sent.at(-1)).toMatchObject({ type: "refused", n: 1, reason: expect.stringContaining("no printed back") });
    expect(boltOn(tabletop)).toMatchObject({ face: "front" });
    ann.say(turn(2, true));
    expect(heard(spine)).toEqual(["Ann card.turned-face-down"]);
  });

  it("goes with the card: one whose return failed is as it was, and one that comes again is as the Shuffler says", () => {
    const { tabletop, spine, ann } = aTableWith(delver);
    ann.say(transform(1, "back"));
    ann.say(turn(2, true));
    heard(spine);
    drops(tabletop, ann, returnBolt(3, 1));
    spine.told[2].answer(REFUSED);
    expect(boltOn(tabletop)).toMatchObject({ arrival: 2, face: "back", faceDown: true });
    drops(tabletop, ann, returnBolt(4, 2));
    tabletop.cardArrives(delver);
    expect(boltOn(tabletop)).toMatchObject({ arrival: 3, face: "front", faceDown: false });
  });
});

describe("a returned card", () => {
  const departing = (tabletop: SharedTabletop) => [...tabletop.table().departing.values()].map(({ instanceId, arrival, at }) => ({ instanceId, arrival, at }));
  const HEARD: SpineAnswer = { kind: "heard" };
  const onItsWay = (arrival: number) => [{ instanceId: bolt.instanceId, arrival, at: LET_GO }];
  function returned() {
    const { tabletop, spine, lines } = aSharedTabletop();
    const ann = sitDown(tabletop, "ann-1");
    drops(tabletop, ann, returnBolt(1, 1));
    return { tabletop, spine, lines, ann };
  }

  it("is on its way from where it was let go until the Spine has heard, for whoever joins too", () => {
    const { tabletop, spine, ann } = returned();
    expect([boltOn(tabletop), departing(tabletop)]).toEqual([undefined, onItsWay(1)]);
    expect(sitDown(tabletop).sent.at(-1)).toMatchObject({ type: "welcome", table: { departing: [expect.objectContaining({ instanceId: bolt.instanceId, at: LET_GO })] } });
    spine.told[0].answer({ kind: "unreachable", reason: "network_error" });
    vi.advanceTimersByTime(3_000);
    expect(departing(tabletop)).toEqual(onItsWay(1));
    spine.told.at(-1)!.answer(HEARD);
    expect(departing(tabletop)).toEqual([]);
    expect(ann.sent.at(-1)).toMatchObject({ type: "happened", action: { kind: "return heard", card: bolt.instanceId, arrival: 1 } });
  });

  it.each([{ kind: "move card", to: LET_GO, pointer: LET_GO }, { kind: "tap card", tapped: true }, { kind: "turn card over", faceDown: true }, { kind: "return card", to: LET_GO }])("can't be acted on: $kind", (action) => {
    const { tabletop, spine, ann } = returned();
    ann.say({ type: "act", n: 2, action: { card: bolt.instanceId, arrival: 1, ...action } });
    expect(ann.sent.at(-1)).toMatchObject({ type: "refused", n: 2, reason: expect.stringContaining("on its way") });
    expect([departing(tabletop), spine.told.length]).toEqual([onItsWay(1), 1]);
  });

  it("is the Shuffler's once it says so: taken back, or played again", () => {
    const first = returned();
    expect(first.tabletop.cardTakenBack(bolt.instanceId)).toBe(true);
    expect([departing(first.tabletop), first.ann.sent.at(-1)]).toEqual([[], expect.objectContaining({ action: { kind: "card taken back", card: bolt.instanceId, arrival: 1 } })]);

    const { tabletop, ann, spine } = returned();
    expect(tabletop.cardArrives(bolt)).toBe("landed");
    expect([departing(tabletop), boltOn(tabletop)!.arrival]).toEqual([[], 2]);
    drops(tabletop, ann, returnBolt(2, 2));
    const before = (ann.sent.at(-1) as any).seq;
    spine.told[0].answer(HEARD);
    expect([departing(tabletop), (ann.sent.at(-1) as any).seq], "the answer for the first arrival changes nothing").toEqual([onItsWay(2), before]);
    spine.told[1].answer(HEARD);
    expect(departing(tabletop)).toEqual([]);
  });

  it("is in one place when the Spine refuses it", () => {
    const { tabletop, spine } = returned();
    spine.told[0].answer(REFUSED);
    expect([departing(tabletop), boltOn(tabletop)!.arrival]).toEqual([[], 2]);
  });
});

describe("when the Spine is behind", () => {
  const isBehind = (tabletop: SharedTabletop) => tabletop.table().spineIsBehind;
  const tap = (n: number, tapped: boolean) => ({ type: "act", n, action: { kind: "tap card", card: bolt.instanceId, arrival: 1, tapped } });
  const told = (socket: MinimalSocket) => (socket.sent as any[]).filter((m) => m.action?.kind === "spine is behind").map((m) => m.action.behind);

  it("the table says so once something has waited 4 s, a tap too, and to whoever joins", () => {
    const { tabletop, spine, lines } = aSharedTabletop();
    const ann = sitDown(tabletop, "ann-1");
    ann.say(tap(1, true));
    spine.told[0].answer({ kind: "unreachable", reason: "network_error" });
    vi.advanceTimersByTime(3_999);
    expect(isBehind(tabletop)).toBe(false);
    vi.advanceTimersByTime(1);
    expect([isBehind(tabletop), told(ann)]).toEqual([true, [true]]);
    expect(sitDown(tabletop).sent.at(-1)).toMatchObject({ type: "welcome", table: { spineIsBehind: true } });
    expect(lines.at(-1)).toContain("warn: told the players the Spine is behind");

    vi.advanceTimersByTime(10_000);
    spine.told.at(-1)!.answer({ kind: "heard" });
    expect([isBehind(tabletop), told(ann)]).toEqual([false, [true, false]]);
    expect(lines.at(-1)).toContain("info: told the players the Spine has caught up");
  });

  it("says it until nothing waits, and for 3 s at least, so it doesn't blink", () => {
    const { tabletop, spine } = aSharedTabletop();
    const ann = sitDown(tabletop, "ann-1");
    ann.say(tap(1, true));
    vi.advanceTimersByTime(4_500);
    spine.told[0].answer({ kind: "heard" });
    vi.advanceTimersByTime(1_000);
    ann.say(tap(2, false));
    vi.advanceTimersByTime(2_000);
    expect(told(ann), "something waits again").toEqual([true]);
    spine.told.at(-1)!.answer({ kind: "heard" });
    expect(told(ann)).toEqual([true, false]);

    ann.say(tap(3, true));
    vi.advanceTimersByTime(4_100);
    spine.told.at(-1)!.answer({ kind: "heard" });
    vi.advanceTimersByTime(2_899);
    expect(told(ann)).toEqual([true, false, true]);
    vi.advanceTimersByTime(1);
    expect(told(ann)).toEqual([true, false, true, false]);
  });

  it("counts from when an event began to wait, behind others too", () => {
    const { tabletop, spine } = aSharedTabletop();
    const ann = sitDown(tabletop, "ann-1");
    ann.say(tap(1, true));
    vi.advanceTimersByTime(1_000);
    ann.say(tap(2, false));
    vi.advanceTimersByTime(2_000);
    spine.told[0].answer({ kind: "heard" });
    vi.advanceTimersByTime(1_999);
    expect(isBehind(tabletop)).toBe(false);
    vi.advanceTimersByTime(1);
    expect(isBehind(tabletop)).toBe(true);
  });

  it("never comes up while the Spine keeps up", () => {
    const { tabletop, spine } = aSharedTabletop();
    const ann = sitDown(tabletop, "ann-1");
    for (let n = 1; n <= 20; n++) {
      ann.say(tap(n, n % 2 === 1));
      vi.advanceTimersByTime(900);
      spine.told.at(-1)!.answer({ kind: "heard" });
    }
    vi.advanceTimersByTime(10_000);
    expect(told(ann)).toEqual([]);
  });
});

describe("a return the Spine refuses for good", () => {
  it("puts the card back near its library, as a new arrival", () => {
    const { tabletop, spine, lines } = aSharedTabletop();
    drops(tabletop, sitDown(tabletop, "ann-1"), returnBolt(1, 1));
    expect(boltOn(tabletop)).toBeUndefined();
    spine.told[0].answer(REFUSED);
    const library = tabletop.table().zones.find((z) => z.kind === "library")!;
    expect(boltOn(tabletop)).toMatchObject({ arrival: 2, at: placesNearTheLibrary(library)[0], zone: null });
    expect(lines).toContainEqual(expect.stringContaining("error: the Spine refused an event for good"));
  });

  it("steps each card along past the last one there", () => {
    const { tabletop, spine } = aSharedTabletop();
    const second = { ...bolt, instanceId: "44444444-4444-4444-8444-444444444444" };
    const third = { ...bolt, instanceId: "55555555-5555-4555-8555-555555555555" };
    for (const card of [second, third]) tabletop.cardArrives(card);
    const ann = sitDown(tabletop, "ann-1");
    const library = tabletop.table().zones.find((z) => z.kind === "library")!;
    const spot = (nth: number) => placesNearTheLibrary(library)[nth];
    let n = 0;
    const refuse = (card: string) => {
      drops(tabletop, ann, { type: "act", n: ++n, action: { kind: "return card", card, arrival: 1, to: LET_GO } });
      spine.told.at(-1)!.answer(REFUSED);
      return tabletop.table().cards.get(card)!.at;
    };
    expect([refuse(bolt.instanceId), refuse(second.instanceId)]).toEqual([spot(0), spot(1)]);
    drops(tabletop, ann, { type: "act", n: ++n, action: { kind: "move card", card: bolt.instanceId, arrival: 2, to: LET_GO, pointer: LET_GO } });
    spine.told.at(-1)!.answer({ kind: "heard" });
    expect(refuse(third.instanceId), "the first place is free, and a card there would cover the second").toEqual(spot(2));
  });

  it("starts over where there are fewest cards, once the last place is taken", () => {
    const { tabletop, spine } = aSharedTabletop();
    const ann = sitDown(tabletop, "ann-1");
    const library = tabletop.table().zones.find((z) => z.kind === "library")!;
    const places = placesNearTheLibrary(library);
    let n = 0;
    const move = (card: string, to: Point) => drops(tabletop, ann, { type: "act", n: ++n, action: { kind: "move card", card, arrival: 2, to, pointer: to } });
    const nth = (i: number) => `44444444-4444-4444-8444-${String(i).padStart(12, "0")}`;
    const at = Array.from({ length: places.length + 2 }, (_, i) => {
      const card = { ...bolt, instanceId: nth(i) };
      tabletop.cardArrives(card);
      drops(tabletop, ann, { type: "act", n: ++n, action: { kind: "return card", card: card.instanceId, arrival: 1, to: LET_GO } });
      spine.told.at(-1)!.answer(REFUSED);
      const { at } = tabletop.table().cards.get(card.instanceId)!;
      if (i === 5) move(nth(3), LET_GO);
      if (i === 6) move(nth(6), { x: at.x - 5, y: at.y - 5 });
      if (i === 5 || i === 6) spine.told.at(-1)!.answer({ kind: "heard" });
      return at;
    });
    expect(at).toEqual([...places, places[3], places[0]]);
  });

  it("leaves the card alone when the Shuffler has taken it back since", () => {
    const { tabletop, spine } = aSharedTabletop();
    drops(tabletop, sitDown(tabletop, "ann-1"), returnBolt(1, 1));
    tabletop.cardTakenBack(bolt.instanceId);
    spine.told[0].answer(REFUSED);
    expect(boltOn(tabletop)).toBeUndefined();
  });

  it("leaves the card alone when it has been played and returned again since", () => {
    const { tabletop, spine } = aSharedTabletop();
    const ann = sitDown(tabletop, "ann-1");
    drops(tabletop, ann, returnBolt(1, 1));
    tabletop.cardArrives(bolt);
    drops(tabletop, ann, returnBolt(2, 2));
    spine.told[0].answer(REFUSED);
    expect(boltOn(tabletop)).toBeUndefined();
    spine.told[1].answer({ kind: "heard" });
    expect(boltOn(tabletop)).toBeUndefined();
  });
});

describe("the outbox", () => {
  const event = (id: string) => ({ id, tableId: "t", name: "card.moved", initiator: { playerName: "Ann" }, occurredIn: "tabletop", origin: "tabletop.shared", significance: "physical", schemaVersion: 1, payload: {} }) as Envelope<object>;
  function anOutbox() {
    const spine = aSpine();
    const { lines, reports } = aReporter();
    const outbox = startSpineOutbox(spine, reports, {}, () => {});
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
    expect(lines).toEqual([expect.stringContaining("warn: told the players the Spine is behind"), expect.stringContaining("warn: the Spine didn't take an event")]);
    vi.advanceTimersByTime(20_000);
    expect(lines.filter((l) => l.startsWith("error: events for the Spine are stuck"))).toHaveLength(1);
    vi.advanceTimersByTime(STUCK_AGAIN_EVERY_MS);
    expect(lines.filter((l) => l.startsWith("error"))).toHaveLength(2);
    spine.told.at(-1)!.answer({ kind: "heard" });
    expect(lines.slice(-2)).toEqual([expect.stringContaining("info: the Spine heard an event after retries"), expect.stringContaining("info: told the players the Spine has caught up")]);
  });
});
