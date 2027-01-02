import { describe, expect, it, onTestFinished, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { CardPicture } from "../src/client/sharedTabletop/CardPicture";
import { inOthersHands, litZone, moveHold, takeHold, whereItIs } from "../src/client/sharedTabletop/hold";
import { menuItems } from "../src/client/sharedTabletop/menuItems";
import { rememberSeat } from "../src/client/sharedTabletop/rememberSeat";
import { whatIsLate } from "../src/client/sharedTabletop/TableStatus";
import { toScreen, toTable, wholeTable, zoomedAt } from "../src/client/sharedTabletop/view";
import { startSharedTabletopClient } from "../src/client/sharedTabletop/tableClient";
import type { Card } from "../src/shared/sharedTabletop/table";
import { toWire } from "../src/shared/sharedTabletop/protocol";
import { startSharedTabletop } from "../src/server/sharedTabletop/tableServer";
import { commandZoneBounds, graveyardBounds, libraryBounds, playmatBounds } from "../src/server/cardLayout";
import { PRINTED } from "./support/aCard";

const FRONT = "https://example.com/front.jpg";
const BACK = "https://example.com/back.jpg";
const CARD_BACK = "https://example.com/cardback.jpg";

describe("what a card shows", () => {
  const unsleeved = { sleeveColor: null, cardBackImageUrl: CARD_BACK };
  const sleeved = { sleeveColor: "#00ff00", cardBackImageUrl: null };
  const show = (card: object, sleeve: Parameters<typeof CardPicture>[0]["sleeve"]) =>
    renderToStaticMarkup(<CardPicture w={170} sleeve={sleeve} card={{ cardName: "Delver", face: "front", faceDown: false, frontImageUrl: FRONT, backImageUrl: BACK, ...card }} />);
  const pictures = (html: string) => [...html.matchAll(/src="([^"]+)"/g)].map((m) => m[1]);

  it.each([
    ["its front", {}, unsleeved, [FRONT], false],
    ["its back", { face: "back" }, unsleeved, [BACK], false],
    ["its front, when its back has no picture", { face: "back", backImageUrl: null }, unsleeved, [FRONT], false],
    ["its front in a sleeve", {}, sleeved, [FRONT], true],
    ["its back in a sleeve", { face: "back" }, sleeved, [BACK], true],
    ["the card back, face down", { faceDown: true }, unsleeved, [CARD_BACK], false],
    ["the card back, face down with its back up", { faceDown: true, face: "back" }, unsleeved, [CARD_BACK], false],
    ["only the sleeve, face down", { faceDown: true, face: "back" }, sleeved, [], true],
  ])("%s", (_, card, sleeve, expected, inASleeve) => {
    const html = show(card, sleeve);
    expect([pictures(html), html.includes("background:#00ff00")]).toEqual([expected, inASleeve]);
  });
  it("grey, face down with no sleeve or card back", () => {
    for (const sleeve of [undefined, { sleeveColor: null, cardBackImageUrl: null }]) expect(show({ faceDown: true }, sleeve)).toContain("background:#3a3a3a");
  });
});

describe("the tab's seat", () => {
  function aTab(href: string, kept = new Map<string, string>()) {
    const tab = {
      location: { href },
      history: { state: null, replaceState: (_: unknown, __: string, url: URL) => void (tab.location.href = String(url)) },
      sessionStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) },
    };
    return { tab: tab as unknown as Window, kept };
  }

  it("comes from the link, leaves the address, and is there after a reload", () => {
    const { tab, kept } = aTab("http://t.test/tt/kitchen?seat=ann-1&x=2");
    expect(rememberSeat("kitchen", tab)).toBe("ann-1");
    expect(tab.location.href).toBe("http://t.test/tt/kitchen?x=2");
    expect(rememberSeat("kitchen", tab)).toBe("ann-1");
    expect(rememberSeat("another", tab)).toBeUndefined();
    expect(rememberSeat("kitchen", aTab("http://t.test/tt/kitchen?seat=bo-1", kept).tab)).toBe("bo-1");
  });
  it("is nobody's without a link", () => expect(rememberSeat("kitchen", aTab("http://t.test/tt/kitchen").tab)).toBeUndefined());
});

const pointer = { pointerId: 1, touch: false };
const ann = { ...PRINTED, cardDefinitionId: "d", cardSource: "scryfall" as const, owner: "ann-1", face: "front" as const, faceDown: false };
function aTable() {
  const tabletop = startSharedTabletop({ slug: "kitchen", spine: { tell() {} }, reports: { info() {}, warn() {}, error() {} } });
  tabletop.seatJoins({ seatId: "ann-1", playerName: "Ann", seatIndex: 0 }, [{ ...ann, instanceId: "commander", isCommander: true, gameCardIndex: null }]);
  tabletop.seatJoins({ seatId: "bo-1", playerName: "Bo", seatIndex: 1 });
  tabletop.cardArrives({ ...ann, instanceId: "bolt", gameCardIndex: 4 });
  return tabletop.table();
}

describe("holding a card", () => {
  const view = wholeTable(1280, 720);
  const bolt = aTable().cards.get("bolt")!;
  const corner = toScreen(view, { x: bolt.at.x - 80, y: bolt.at.y - 110 });

  it("a press that hardly moves isn't a drag, and one that comes back still is", () => {
    const hold = takeHold(bolt, view, corner, pointer);
    expect(moveHold(hold, { x: corner.x + 3, y: corner.y }).dragging).toBe(false);
    expect(moveHold(takeHold(bolt, view, corner, { pointerId: 1, touch: true }), { x: corner.x + 5, y: corner.y }).dragging).toBe(false);
    expect(moveHold(moveHold(hold, { x: corner.x + 5, y: corner.y }), corner).dragging).toBe(true);
  });

  it("held by its corner, it keeps its place under the pointer, whatever the zoom", () => {
    const hold = moveHold(takeHold(bolt, view, corner, pointer), { x: 400, y: 300 });
    for (const v of [view, zoomedAt(view, { x: 10, y: 10 }, 3)]) {
      const it = whereItIs(hold, v);
      expect(it.to.x - it.pointer.x).toBeCloseTo(80);
      expect(it.to.y - it.pointer.y).toBeCloseTo(110);
    }
  });
});

describe("clicking a card", () => {
  /** Ann's tab, wired to a table with no wire between: each frame arrives when the test says. */
  function annsTab() {
    const tabletop = startSharedTabletop({ slug: "kitchen", spine: { tell() {} }, reports: { info() {}, warn() {}, error() {} } });
    ["Ann", "Bo"].forEach((playerName, seatIndex) => tabletop.seatJoins({ seatId: `${playerName.toLowerCase()}-1`, playerName, seatIndex }));
    tabletop.cardArrives({ ...ann, instanceId: "11111111-1111-4111-8111-111111111111", cardDefinitionId: "22222222-2222-4222-8222-222222222222", gameCardIndex: 4 });
    const sent: any[] = [];
    let received: (text: string) => void = () => {};
    const client = startSharedTabletopClient({
      seatId: "ann-1",
      network: { dial: (handlers) => ((received = handlers.received), queueMicrotask(handlers.opened), { send: (text) => void sent.push(JSON.parse(text)), hangUp() {} }) },
    });
    onTestFinished(() => client.close());
    received(JSON.stringify({ type: "welcome", seq: 1, table: toWire(tabletop.table()), yourLast: 0, cursors: [] }));
    const pressed = [...client.table()!.cards.values()].at(-1)!;
    const bos = (action: object) => received(JSON.stringify({ type: "happened", seq: 2, action: { card: pressed.instanceId, arrival: 1, ...action } }));
    const bosHand = (holding?: object, x = 50) => received(JSON.stringify({ type: "cursor", session: "bos", name: "Bo", at: { x, y: 60 }, holding }));
    return { client, pressed, bos, bosHand, sent, acts: () => sent.filter((m) => m.type === "act").map((m) => m.action), now: () => client.table()!.cards.get(pressed.instanceId) };
  }

  it("taps it at once, and again untaps it", () => {
    const { client, pressed, acts, now } = annsTab();
    expect([client.click(pressed), now()!.tapped]).toEqual(["done", true]);
    expect([client.click(now()!), now()!.tapped]).toEqual(["done", false]);
    expect(acts().map((a) => a.tapped)).toEqual([true, false]);
  });
  it("means what the player saw when they pressed, though someone tapped it since", () => {
    const { client, pressed, bos, acts, now } = annsTab();
    bos({ kind: "tap card", tapped: true });
    expect([client.click(pressed), now()!.tapped, acts()]).toEqual(["no change", true, []]);
  });
  it("does nothing once the card has moved or left, even before the page has drawn that", () => {
    for (const since of [{ kind: "move card", to: { x: 9, y: 9 }, pointer: { x: 9, y: 9 } }, { kind: "return card", to: { x: 1, y: 1 } }]) {
      const { client, pressed, bos, acts } = annsTab();
      bos(since);
      expect([client.click(pressed), acts()]).toEqual(["nothing to act on", []]);
    }
  });
  it("chosen from its menu, an action happens at once, once, and only while the card is there", () => {
    const { client, pressed, bos, acts, now } = annsTab();
    const over = { kind: "turn card over" as const, card: pressed.instanceId, arrival: 1, faceDown: true };
    expect([client.choose(pressed, over), now()!.faceDown, client.choose(pressed, over)]).toEqual(["done", true, "no change"]);
    bos({ kind: "move card", to: { x: 9, y: 9 }, pointer: { x: 9, y: 9 } });
    expect([client.choose(pressed, { ...over, faceDown: false }), acts()]).toEqual(["nothing to act on", [over]]);
  });
  it("in another's hand, a card can't be clicked, chosen for, or dropped, until they let go", () => {
    const { client, pressed, bosHand, acts } = annsTab();
    const once = { card: pressed.instanceId, arrival: 1 };
    const over = { kind: "turn card over" as const, ...once, faceDown: true };
    client.pointAt({ x: 3, y: 4 }, { ...once, from: pressed.at, grab: { x: 0, y: 0 } });
    bosHand({ ...once, from: pressed.at, grab: { x: 1, y: 2 } });
    expect(client.heldBy(pressed.instanceId)).toMatchObject({ name: "Bo" });
    expect([client.click(pressed), client.choose(pressed, over), client.drop({ x: 3, y: 4 }), acts()]).toEqual(["in another hand", "in another hand", "in another hand", []]);
    bosHand();
    expect([client.heldBy(pressed.instanceId), client.click(pressed)]).toEqual([undefined, "done"]);
  });
  it("says again what its player holds, and that they let go, with each ping", () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const { client, pressed, sent } = annsTab();
    const holding = { card: pressed.instanceId, arrival: 1, from: pressed.at, grab: { x: 0, y: 0 } };
    client.pointAt({ x: 1, y: 2 }, holding);
    client.pointAt({ x: 1, y: 2 });
    sent.length = 0;
    vi.advanceTimersByTime(5_000);
    expect(sent).toEqual([{ type: "ping" }, { type: "cursor", at: { x: 1, y: 2 } }]);
  });
  it("in a graveyard brings it to the front, unless it's there", () => {
    const { client, pressed, bos, acts } = annsTab();
    const inIt = { x: graveyardBounds(0).x + 90, y: graveyardBounds(0).y + 90 };
    bos({ kind: "move card", to: inIt, pointer: inIt });
    expect([client.click(client.table()!.cards.get(pressed.instanceId)!), acts()]).toEqual(["no change", []]);
  });
});

describe("what a card's menu offers", () => {
  const card = aTable().cards.get("bolt")!;
  const twoFaced = { ...card, backImageUrl: BACK };
  const once = { card: "bolt", arrival: 1 };
  const offers = (card: Card) => menuItems(card).map((i) => i.label);
  it("the words tldraw's table has, each for what the card isn't yet", () => {
    expect(offers(twoFaced)).toEqual(["Transform", "Turn face down", "Tap"]);
    expect(offers({ ...twoFaced, face: "back", faceDown: true, tapped: true })).toEqual(["Turn face up", "Untap"]);
  });
  it("no Transform, for a card with no printed back, or one that's face down", () => {
    expect(offers(card)).toEqual(["Turn face down", "Tap"]);
    expect(offers({ ...twoFaced, faceDown: true })).toEqual(["Turn face up", "Tap"]);
  });
  it("the state it wants, in a graveyard too", () => {
    const zone = { kind: "graveyard" as const, seatId: "ann-1" };
    expect(menuItems({ ...twoFaced, zone }).map((i) => i.action)).toEqual([
      { kind: "transform card", ...once, face: "back" },
      { kind: "turn card over", ...once, faceDown: true },
      { kind: "tap card", ...once, tapped: true },
    ]);
    expect(menuItems({ ...twoFaced, face: "back", faceDown: true, tapped: true }).map((i) => i.action)).toEqual([
      { kind: "turn card over", ...once, faceDown: false },
      { kind: "tap card", ...once, tapped: false },
    ]);
  });
});

describe("what everyone is told when the Spine is behind", () => {
  const table = aTable();
  const bolt = table.cards.get("bolt")!;
  const late = (...owners: string[]) => whatIsLate({ ...table, departing: new Map(owners.map((owner, i) => [`card ${i}`, { ...bolt, instanceId: `card ${i}`, owner }])) });
  it.each([
    ["only moves and taps wait", [], "The game's log is out of breath rn. It'll catch up. Everyone here sees every move."],
    ["one card waits", ["ann-1"], "Ann's hand is slippery rn. Struggling to move the card to it. It'll show up above the hand."],
    ["one player's cards wait", ["bo-1", "bo-1"], "Bo's hand is slippery rn. Struggling to move the cards to it. They'll show up above the hand."],
    ["several players' cards wait", ["ann-1", "bo-1"], "Our hands are slippery rn. Struggling to move the cards to them. Each will show up above its hand."],
  ])("%s", (_, owners, words) => expect(late(...owners)).toBe(words));
});

describe("cards in others' hands", () => {
  const table = aTable();
  const cursor = { session: "s", name: "Bo", at: { x: 100, y: 200 } };
  const shown = (holding?: object) => [...inOthersHands(table, [{ ...cursor, holding } as Parameters<typeof inOthersHands>[1][number]])];
  const grab = { x: 30, y: -40 };
  const from = table.cards.get("bolt")!.at;
  it("one is where its holder points, plus their grab", () => expect(shown({ card: "bolt", arrival: 1, from, grab })).toEqual([["bolt", { x: 130, y: 160 }]]));
  it("an empty hand, an earlier arrival, or a card that left or has moved since shows nothing", () =>
    expect([shown(), shown({ card: "bolt", arrival: 9, from, grab }), shown({ card: "gone", arrival: 1, from, grab }), shown({ card: "bolt", arrival: 1, from: { ...from, x: from.x + 1 }, grab })]).toEqual([[], [], [], []]));
});

it("zooming keeps what's under the pointer there", () => {
  const view = wholeTable(1280, 720);
  const at = { x: 321, y: 123 };
  const zoomed = zoomedAt(view, at, 2);
  expect(toTable(zoomed, at).x).toBeCloseTo(toTable(view, at).x);
  expect(toTable(zoomed, at).y).toBeCloseTo(toTable(view, at).y);
  expect(zoomed.scale).toBeCloseTo(view.scale * 2);
});

describe("the zone that lights up", () => {
  const table = aTable();
  const middle = (b: { x: number; y: number; w: number; h: number }) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
  const lit = (card: string, pointer: { x: number; y: number }) => {
    const zone = litZone(table, table.cards.get(card)!, pointer);
    return zone && `${zone.kind} ${zone.seatId}`;
  };
  it.each([
    ["a playmat", "bolt", middle(playmatBounds(1)), "playmat bo-1"],
    ["a graveyard", "bolt", middle(graveyardBounds(1)), "graveyard bo-1"],
    ["the card's own library", "bolt", middle(libraryBounds(0)), "library ann-1"],
    ["not someone else's library", "bolt", middle(libraryBounds(1)), null],
    ["not a library, for a commander", "commander", middle(libraryBounds(0)), null],
    ["the command zone, for its commander", "commander", middle(commandZoneBounds(0)), "command ann-1"],
    ["not the command zone, for another card", "bolt", middle(commandZoneBounds(0)), null],
    ["never the Stack", "bolt", { x: 0, y: 0 }, null],
  ])("%s", (_, card, at, expected) => expect(lit(card, at)).toBe(expected));
});
