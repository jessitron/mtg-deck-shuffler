import { describe, expect, it } from "vitest";
import { startDepartures } from "../src/client/sharedTabletop/departures";
import { SWIRL_MS } from "../src/client/swirl";
import { startSharedTabletop } from "../src/server/sharedTabletop/tableServer";
import { apply, type Action, type Table } from "../src/shared/sharedTabletop/table";
import { PRINTED } from "./support/aCard";

const bolt = { ...PRINTED, instanceId: "bolt", cardDefinitionId: "d", cardSource: "scryfall" as const, owner: "ann-1", gameCardIndex: 4, face: "front" as const, faceDown: false };
function aTable(): Table {
  const tabletop = startSharedTabletop({ slug: "kitchen", spine: { tell() {} }, reports: { info() {}, warn() {}, error() {} } });
  tabletop.seatJoins({ seatId: "ann-1", playerName: "Ann", seatIndex: 0 });
  tabletop.cardArrives(bolt);
  return tabletop.table();
}

describe("the swirls a page draws", () => {
  const returned = (arrival = 1, x = 7): Action => ({ kind: "return card", card: "bolt", arrival, to: { x, y: 8 } });
  const heard = (arrival = 1): Action => ({ kind: "return heard", card: "bolt", arrival });
  const aPage = (...shownFirst: Action[]) => aPageOf(() => false, ...shownFirst);
  function aPageOf(isStill: () => boolean, ...shownFirst: Action[]) {
    let table = shownFirst.reduce(apply, aTable());
    let now = 1_000;
    const departures = startDepartures(() => now, isStill);
    departures.see(table);
    return {
      departures,
      then: (action: Action) => departures.see((table = apply(table, action))),
      shows: (next: Table) => departures.see((table = next)),
      wait: (ms: number) => void (now += ms),
      table: () => table,
      drawn: () => departures.shown().map(({ key, fliesIn, leaving, card }) => `${key}${fliesIn ? " flies in" : ""}${leaving ? ", leaving" : ""} from ${card.at.x}`),
    };
  }

  it("a card flies in, spins, and leaves once the Spine has heard", () => {
    const page = aPage();
    page.then(returned());
    expect(page.drawn()).toEqual(["bolt 1 flies in from 7"]);
    page.then(heard());
    expect(page.drawn()).toEqual(["bolt 1 flies in, leaving from 7"]);
    page.departures.over("bolt 1");
    expect(page.drawn()).toEqual([]);
  });
  it("one answered at once still gets its whole way in first", () => {
    const page = aPage();
    page.then(returned());
    page.wait(5);
    page.then(heard());
    expect(page.departures.untilItIsIn(page.departures.shown()[0])).toBe(SWIRL_MS - 5);
    page.wait(SWIRL_MS);
    expect(page.departures.untilItIsIn(page.departures.shown()[0])).toBe(0);
  });
  it("one that was on its way at the first look only spins", () => {
    const page = aPage(returned());
    expect(page.drawn()).toEqual(["bolt 1 from 7"]);
    expect(page.departures.untilItIsIn(page.departures.shown()[0])).toBe(0);
  });
  it("the server's word after the player's own doesn't start it again, even from another spot", () => {
    const page = aPage();
    const before = page.table();
    page.then(returned());
    const [first] = page.departures.shown();
    page.shows(apply(before, returned(1, 99)));
    expect(page.departures.shown()).toEqual([first]);
    expect(page.departures.shown()[0]).toBe(first);
  });
  it("a card back on the table stops at once, leaving or not, and its next return flies in again", () => {
    const page = aPage();
    const before = page.table();
    page.then(returned());
    page.shows(before);
    expect(page.drawn()).toEqual([]);
    page.then(returned());
    page.then(heard());
    page.then({ kind: "card arrives", card: { ...before.cards.get("bolt")!, arrival: 2 } });
    expect(page.drawn()).toEqual([]);
    page.then(returned(2));
    expect(page.drawn()).toEqual(["bolt 2 flies in from 7"]);
  });
  it("with reduced motion, a card waits without a way in, and is gone once the Spine has heard", () => {
    const page = aPageOf(() => true);
    page.then(returned());
    expect(page.drawn()).toEqual(["bolt 1 from 7"]);
    page.then(heard());
    expect(page.drawn()).toEqual([]);
  });
  it("a card the Shuffler takes back from the table has no swirl", () => {
    const page = aPage();
    page.then({ kind: "card taken back", card: "bolt", arrival: 1 });
    expect(page.drawn()).toEqual([]);
  });
});
