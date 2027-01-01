import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { CardPicture } from "../src/client/sharedTabletop/CardPicture";
import { inOthersHands, litZone, moveHold, takeHold, whereItIs } from "../src/client/sharedTabletop/hold";
import { rememberSeat } from "../src/client/sharedTabletop/rememberSeat";
import { toScreen, toTable, wholeTable, zoomedAt } from "../src/client/sharedTabletop/view";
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
    const hold = takeHold(bolt, bolt.at, view, corner, pointer);
    expect(moveHold(hold, { x: corner.x + 3, y: corner.y }).dragging).toBe(false);
    expect(moveHold(takeHold(bolt, bolt.at, view, corner, { pointerId: 1, touch: true }), { x: corner.x + 5, y: corner.y }).dragging).toBe(false);
    expect(moveHold(moveHold(hold, { x: corner.x + 5, y: corner.y }), corner).dragging).toBe(true);
  });

  it("held by its corner, it keeps its place under the pointer, whatever the zoom", () => {
    const hold = moveHold(takeHold(bolt, bolt.at, view, corner, pointer), { x: 400, y: 300 });
    for (const v of [view, zoomedAt(view, { x: 10, y: 10 }, 3)]) {
      const it = whereItIs(hold, v);
      expect(it.to.x - it.pointer.x).toBeCloseTo(80);
      expect(it.to.y - it.pointer.y).toBeCloseTo(110);
    }
  });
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
  it("picked out of someone's hand, a card stays under the pointer that took it", () => {
    const view = wholeTable(1280, 720);
    const drawn = { x: 130, y: 160 };
    const { to } = whereItIs(takeHold(table.cards.get("bolt")!, drawn, view, toScreen(view, { x: 140, y: 170 }), pointer), view);
    expect([to.x, to.y]).toEqual([expect.closeTo(130), expect.closeTo(160)]);
  });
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
  const lit = (card: string, at: { x: number; y: number }, to = at) => {
    const zone = litZone(table, table.cards.get(card)!, { pointer: at, to });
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
  it("not the command zone, when the commander's middle would land outside", () => expect(lit("commander", middle(commandZoneBounds(0)), middle(playmatBounds(0)))).toBeNull());
});
