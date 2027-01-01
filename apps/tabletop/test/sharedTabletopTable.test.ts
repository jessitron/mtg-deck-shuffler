import { PRINTED } from "./support/aCard";
import { describe, expect, it } from "vitest";
import { spineEnvelope } from "../src/server/sharedTabletop/spineEnvelope";
import { CARD_H, CARD_W, graveyardBounds, libraryBounds, playmatBounds } from "../src/server/cardLayout";
import { validateIncomingEvent } from "../src/server/contractValidation";
import { startSharedTabletop } from "../src/server/sharedTabletop/tableServer";
import { apply, changesZone, whatADropMeans, zoneAt, zoneOf, type Card, type PlayerAction, type Table } from "../src/shared/sharedTabletop/table";
import { parseClientMessage } from "../src/shared/sharedTabletop/protocol";

const quiet = { info() {}, warn() {}, error() {} };
const ANN = { seatId: "ann-1", playerName: "Ann", seatIndex: 0 };
const BO = { seatId: "bo-1", playerName: "Bo", seatIndex: 1 };
const bolt = { instanceId: "11111111-1111-4111-8111-111111111111", cardDefinitionId: "22222222-2222-4222-8222-222222222222", cardSource: "scryfall" as const, owner: ANN.seatId, gameCardIndex: 4, face: "front" as const, faceDown: false, ...PRINTED };
const commander = { ...bolt, instanceId: "33333333-3333-4333-8333-333333333333", gameCardIndex: null };

/** Ann's and Bo's zones, with Ann's bolt and commander on the Stack. */
function aTable(): Table {
  const tabletop = startSharedTabletop({ slug: "kitchen-1a2b3c4d", spine: { tell() {} }, reports: quiet });
  tabletop.seatJoins(ANN);
  tabletop.seatJoins(BO);
  tabletop.cardArrives(bolt);
  tabletop.cardArrives(commander);
  return tabletop.table();
}
const cardOn = (table: Table, card: { instanceId: string }) => table.cards.get(card.instanceId) as Card;
const middle = (b: { x: number; y: number; w: number; h: number }) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });

describe("what a drop means", () => {
  const table = aTable();
  const library = libraryBounds(0);
  const drop = (card: { instanceId: string }, to: { x: number; y: number }, pointer = to) => whatADropMeans(table, [{ card: cardOn(table, card), to }], pointer).map((a) => a.kind);

  it("a card goes back when the pointer is on its owner's library, though its middle isn't", () => {
    const pointer = { x: library.x + 5, y: library.y + 5 };
    const to = { x: pointer.x + CARD_W / 2 - 200, y: pointer.y + CARD_H / 2 };
    expect(zoneAt(table, to)?.kind).not.toBe("library");
    expect(drop(bolt, to, pointer)).toEqual(["return card"]);
  });

  it("a card stays when its middle is over the library and the pointer isn't", () => {
    const mat = playmatBounds(0);
    expect(drop(bolt, middle(library), { x: mat.x + mat.w - 2, y: mat.y + 100 })).toEqual(["move card"]);
  });

  it("a card moves onto someone else's library", () => expect(drop(bolt, middle(libraryBounds(1)))).toEqual(["move card"]));
  it("a commander moves onto its library: the Shuffler couldn't say which card it is", () => expect(drop(commander, middle(library))).toEqual(["move card"]));
  it("cards dropped together all go back, or none does", () => {
    const both = [bolt, commander].map((c) => ({ card: cardOn(table, c), to: middle(library) }));
    expect(whatADropMeans(table, both, middle(library)).map((a) => a.kind)).toEqual(["move card", "move card"]);
  });
});

it("an action on an earlier arrival of a card changes nothing", () => {
  const table = aTable();
  expect(apply(table, { kind: "return card", card: bolt.instanceId, arrival: 2 })).toBe(table);
});

it("a moved card lies on top of the rest", () => {
  const table = aTable();
  expect([...table.cards.keys()].at(-1)).toBe(commander.instanceId);
  const after = apply(table, { kind: "move card", card: bolt.instanceId, arrival: 1, to: { x: 1, y: 1 } });
  expect([...after.cards.keys()]).toEqual([commander.instanceId, bolt.instanceId]);
});

describe("the Stack is where cards come from, never where they go", () => {
  const table = aTable();
  const onTheStack = { x: 30, y: 30 };
  const move = (from: Table, to: { x: number; y: number }) => apply(from, { kind: "move card", card: bolt.instanceId, arrival: 1, to });
  const zoneOfBolt = (t: Table) => zoneOf(t, cardOn(t, bolt))?.kind ?? "bare table";

  it("a card that just arrived is on it", () => expect(zoneOfBolt(table)).toBe("stack"));
  it("a nudge within it leaves the card on it", () => expect(zoneOfBolt(move(table, onTheStack))).toBe("stack"));
  it("a card dropped there from the battlefield is still on the battlefield", () => {
    const onTheMat = move(table, middle(playmatBounds(0)));
    expect(zoneOfBolt(onTheMat)).toBe("playmat");
    expect(zoneOfBolt(move(onTheMat, onTheStack))).toBe("bare table");
  });
  it("a card that leaves it for bare table and comes back is not on it", () => expect(zoneOfBolt(move(move(table, { x: 560, y: 0 }), onTheStack))).toBe("bare table"));
});

describe("whether a move likely means something", () => {
  const table = aTable();
  const zone = (kind: string, seatId: string | null) => table.zones.find((z) => z.kind === kind && z.seatId === seatId)!;
  const [stack, annsMat, bosMat, annsGraveyard] = [zone("stack", null), zone("playmat", ANN.seatId), zone("playmat", BO.seatId), zone("graveyard", ANN.seatId)];
  it.each([
    ["off the Stack onto bare table", stack, null, true],
    ["off the edge of a playmat", annsMat, null, false],
    ["from bare table to a playmat", null, bosMat, false],
    ["about on bare table", null, null, false],
    ["from one player's playmat to another's", annsMat, bosMat, true],
    ["within a playmat", annsMat, annsMat, false],
    ["from a playmat to a graveyard", annsMat, annsGraveyard, true],
    ["from bare table to a graveyard", null, annsGraveyard, true],
  ])("%s", (_, from, to, means) => expect(changesZone(from, to)).toBe(means));
});

describe("what the Spine hears", () => {
  const table = aTable();
  const tell = (action: PlayerAction, card: { instanceId: string }) => {
    const envelope = spineEnvelope(action, cardOn(table, card), table, BO, "kitchen-1a2b3c4d", "44444444-4444-4444-8444-444444444444");
    expect(validateIncomingEvent(envelope, envelope.name)).toMatchObject({ ok: true });
    return envelope;
  };

  it("a move names the player who moved it, and the zones before and after", () => {
    const to = middle(playmatBounds(0));
    const { initiator, significance, payload } = tell({ kind: "move card", card: bolt.instanceId, arrival: 1, to }, bolt);
    expect(initiator).toEqual({ seatId: "bo-1", playerName: "Bo" });
    expect(significance).toBe("domain");
    expect(payload).toMatchObject({ owner: "ann-1", gameCardIndex: 4, from: { zone: { kind: "stack" } }, to: { ...to, zone: { kind: "playmat", seat: "ann-1" } } });
  });

  it("a nudge within the Stack is physical; a drop there from a graveyard lands on the battlefield", () => {
    const nudge = tell({ kind: "move card", card: bolt.instanceId, arrival: 1, to: { x: 30, y: 30 } }, bolt);
    expect([nudge.significance, nudge.payload]).toEqual(["physical", expect.objectContaining({ to: { x: 30, y: 30, zone: { kind: "stack" } } })]);

    const inTheGraveyard = apply(table, { kind: "move card", card: bolt.instanceId, arrival: 1, to: middle(graveyardBounds(0)) });
    const back = spineEnvelope({ kind: "move card", card: bolt.instanceId, arrival: 1, to: { x: 30, y: 30 } }, cardOn(inTheGraveyard, bolt), inTheGraveyard, BO, "kitchen-1a2b3c4d", "44444444-4444-4444-8444-444444444444");
    expect([back.significance, back.payload]).toEqual(["domain", expect.objectContaining({ from: expect.objectContaining({ zone: { kind: "graveyard", seat: "ann-1" } }), to: { x: 30, y: 30, zone: null } })]);
  });

  it("a commander's move leaves out the index it doesn't have", () =>
    expect(tell({ kind: "move card", card: commander.instanceId, arrival: 1, to: { x: 0, y: 0 } }, commander).payload).not.toHaveProperty("gameCardIndex"));

  it("a return names who returned it, and whose library takes it", () => {
    const { name, initiator, payload } = tell({ kind: "return card", card: bolt.instanceId, arrival: 1 }, bolt);
    expect([name, initiator.playerName, payload]).toEqual(["card.returned", "Bo", expect.objectContaining({ seat: "ann-1", gameCardIndex: 4, fromZone: "stack" })]);
  });

  it("a move that shows a face breaks the contract", () => {
    const envelope = tell({ kind: "move card", card: bolt.instanceId, arrival: 1, to: { x: 0, y: 0 } }, bolt);
    expect(validateIncomingEvent({ ...envelope, payload: { ...envelope.payload, face: "front" } }, "card.moved").ok).toBe(false);
  });
});

describe("reading what a tab sent", () => {
  it.each([
    ["not JSON", "{"],
    ["no type", "{}"],
    ["an action that isn't one", JSON.stringify({ type: "act", n: 1, action: { kind: "steal card", card: "x", arrival: 1 } })],
    ["a move to nowhere", JSON.stringify({ type: "act", n: 1, action: { kind: "move card", card: "x", arrival: 1, to: { x: null, y: 2 } } })],
    ["a hold with no grab", JSON.stringify({ type: "cursor", at: { x: 1, y: 2 }, holding: { card: "x", arrival: 1, from: { x: 1, y: 2 } } })],
    ["a server's action", JSON.stringify({ type: "act", n: 1, action: { kind: "card taken back", card: "x", arrival: 1 } })],
  ])("%s is malformed", (_, text) => expect(parseClientMessage(text)).toEqual({ type: "malformed" }));

  it("another version is out of date, and its gap still gets read", () => {
    const missed = { expected: 3, got: 5, retried: false, noticedBy: "pong" };
    expect(parseClientMessage(JSON.stringify({ type: "hello", protocol: 99, missed }))).toEqual({ type: "out of date", missed });
  });
  it("a cursor says what its player holds, or nothing", () => {
    const holding = { card: "x", arrival: 1, from: { x: 5, y: 6 }, grab: { x: -3, y: 4 } };
    expect(parseClientMessage(JSON.stringify({ type: "cursor", at: { x: 1, y: 2 }, holding }))).toEqual({ type: "cursor", at: { x: 1, y: 2 }, holding });
    expect(parseClientMessage(JSON.stringify({ type: "cursor", at: { x: 1, y: 2 } }))).toEqual({ type: "cursor", at: { x: 1, y: 2 } });
  });
  it("a bad traceparent doesn't matter", () =>
    expect(parseClientMessage(JSON.stringify({ type: "act", n: 1, action: { kind: "return card", card: "x", arrival: 1 }, traceparent: 7 }))).toMatchObject({ type: "act", traceparent: undefined }));
});
