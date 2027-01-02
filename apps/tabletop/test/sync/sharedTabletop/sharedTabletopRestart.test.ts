import { afterEach, beforeEach, expect, it } from "vitest";
import { startSharedTabletopClient, type SharedTabletopClient } from "../../../src/client/sharedTabletop/tableClient";
import type { Envelope } from "../../../src/server/contractValidation";
import { startSharedTabletop, type SharedTabletop, type SharedTabletopSocket } from "../../../src/server/sharedTabletop/tableServer";
import { startNetwork, type SimulatedNetwork } from "../network";
import { startSimulation, type Simulation } from "../simulation";
import { seatId } from "../tableSetting";
import { arrivingCard, uuidOf } from "./simulatedSharedTabletop";

/** The Tabletop restarts under an open tab. The server that comes up remembers nothing: no seats, no cards, no tabs. */
let sim: Simulation;
let network: SimulatedNetwork;
let tabletop: SharedTabletop;
let ann: SharedTabletopClient;
let errors: string[];
let heard: Array<Envelope<any>>;

const card = uuidOf("s0c0");

function aFreshServer() {
  errors = [];
  heard = [];
  tabletop = startSharedTabletop({
    slug: "restarts",
    reports: { info() {}, warn() {}, error: (message) => void errors.push(message) },
    spine: {
      tell(envelope, answered) {
        heard.push(envelope);
        answered({ kind: "heard" });
      },
    },
  });
}

/** As when the Shuffler seats a player and they play a card. */
function annSitsAndPlaysACard() {
  tabletop.seatJoins({ seatId: seatId(0), seatIndex: 0, playerName: "ann" });
  tabletop.cardArrives(arrivingCard("s0c0"));
}

const tap = () => ann.click(ann.table()!.cards.get(card)!);
const isTapped = () => tabletop.table().cards.get(card)?.tapped;

beforeEach(() => {
  sim = startSimulation({ seed: 1 });
  aFreshServer();
  annSitsAndPlaysACard();
  network = startNetwork({ connect: (socket) => tabletop.connect(socket as unknown as SharedTabletopSocket) }, { random: sim.choose, now: () => sim.time.now() });
  sim.time.afterEachStep(() => void network.deliverDue());
  ann = startSharedTabletopClient({
    seatId: seatId(0),
    newId: () => "anns-tab",
    network: { dial: ({ opened, received, closed }) => network.dial("ann", "anns-tab", { opened, received, closed }) },
  });
  sim.time.advance(100);
  for (let i = 0; i < 3; i++) {
    expect(tap()).toBe("done");
    sim.time.advance(100);
  }
  expect([isTapped(), ann.waiting(), heard.length]).toEqual([true, 0, 3]);
});
afterEach(() => {
  ann.close();
  sim.end();
});

/** What ann does just before reaches nobody: her connection is gone, and her tab finds out when it goes quiet. */
function restart({ having = () => {} }: { having?: () => void } = {}) {
  network.killLine("ann", true);
  aFreshServer();
  having();
}
const MORE_THAN_ENOUGH_TO_REDIAL = 20_000;

it("nothing waiting: the tab shows the empty table, and once ann has a seat and a card there, she plays on", () => {
  restart();
  sim.time.advance(MORE_THAN_ENOUGH_TO_REDIAL);
  expect(ann.isConnected()).toBe(true);
  expect([ann.table()!.seats, [...ann.table()!.cards]]).toEqual([[], []]);

  annSitsAndPlaysACard();
  sim.time.advance(100);
  for (const tapped of [true, false]) {
    expect(tap()).toBe("done");
    sim.time.advance(MORE_THAN_ENOUGH_TO_REDIAL);
    expect([isTapped(), ann.waiting(), ann.isConnected()]).toEqual([tapped, 0, true]);
  }
  expect(heard.map((e) => e.name)).toEqual(["card.tapped", "card.untapped"]);
  expect(errors).toEqual([]);
});

it("actions waiting, and an empty table: it refuses them, once, and the tab settles down", () => {
  restart();
  tap();
  tap();
  sim.time.advance(MORE_THAN_ENOUGH_TO_REDIAL);
  expect([ann.waiting(), ann.isConnected(), ann.mustReload()]).toEqual([0, true, false]);
  expect(ann.table()!.cards.size).toBe(0);
  expect([errors, heard]).toEqual([[], []]);
});

it("actions waiting, and ann's seat and card are there again: they count, once each and in order", () => {
  restart({ having: annSitsAndPlaysACard });
  for (let i = 0; i < 3; i++) tap();
  sim.time.advance(MORE_THAN_ENOUGH_TO_REDIAL);
  expect([ann.waiting(), ann.isConnected(), isTapped()]).toEqual([0, true, false]);
  expect(heard.map((e) => e.name)).toEqual(["card.tapped", "card.untapped"]);
  expect(errors).toEqual([]);
});
