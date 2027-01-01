import { PRINTED } from "./support/aCard";
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { litZone } from "../src/client/sharedTabletop/hold";
import { spineEnvelope } from "../src/server/sharedTabletop/spineEnvelope";
import { CARD_H, CARD_W, exileBounds, graveyardBounds, libraryBounds, playmatBounds } from "../src/server/cardLayout";
import { validateIncomingEvent } from "../src/server/contractValidation";
import { startSharedTabletop } from "../src/server/sharedTabletop/tableServer";
import { apply, changesZone, whatAClickMeans, whatADropMeans, whyNothingChanges, zoneAt, type Card, type PlayerAction, type Point, type Table } from "../src/shared/sharedTabletop/table";
import { heldCard, parseClientMessage } from "../src/shared/sharedTabletop/protocol";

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

describe("what a click means", () => {
  const table = aTable();
  const lyingIn = (pointer: Point, to = pointer) => cardOn(apply(table, { kind: "move card", card: bolt.instanceId, arrival: 1, to, pointer }), bolt);
  const once = { card: bolt.instanceId, arrival: 1 };
  it.each([
    ["on the Stack", cardOn(table, bolt)],
    ["on a playmat", lyingIn(middle(playmatBounds(1)))],
    ["on bare table", lyingIn({ x: 560, y: 0 })],
    ["on someone else's library", lyingIn(middle(libraryBounds(1)))],
  ])("%s, a card taps, and a tapped one untaps", (_, card) => {
    expect(whatAClickMeans(card)).toEqual({ kind: "tap card", ...once, tapped: true });
    expect(whatAClickMeans({ ...card, tapped: true })).toEqual({ kind: "tap card", ...once, tapped: false });
  });
  it.each([["graveyard", graveyardBounds(0)], ["exile", exileBounds(1)]])("in a %s, tapped or not, a card comes to the front, even with its middle outside", (_, zone) => {
    const edge = { x: zone.x + 2, y: zone.y + 2 };
    const card = lyingIn(edge, { x: edge.x - 50, y: edge.y });
    for (const tapped of [false, true]) expect(whatAClickMeans({ ...card, tapped })).toEqual({ kind: "bring card to front", ...once });
  });
  it("just outside a graveyard, a card with its middle inside taps", () => {
    const { x, y } = graveyardBounds(0);
    expect(whatAClickMeans(lyingIn({ x: x - 2, y: y + 2 }, { x: x + 50, y: y + 60 })).kind).toBe("tap card");
  });
});

describe("a tap", () => {
  const table = aTable();
  const once = { card: bolt.instanceId, arrival: 1 };
  const tap = (tapped: boolean): PlayerAction => ({ kind: "tap card", ...once, tapped });
  const tapped = apply(table, tap(true));

  it("turns the card where it lies, and leaves the order alone", () => {
    expect(cardOn(table, bolt).tapped).toBe(false);
    expect(cardOn(tapped, bolt)).toEqual({ ...cardOn(table, bolt), tapped: true });
    expect([...tapped.cards.keys()]).toEqual([...table.cards.keys()]);
    expect(cardOn(apply(tapped, tap(false)), bolt)).toEqual(cardOn(table, bolt));
  });
  it("says the state it wants, so a second one changes nothing", () => {
    expect(apply(tapped, tap(true)).cards).toEqual(tapped.cards);
    expect(whyNothingChanges(tapped, tap(true))).toContain("tapped already");
    expect(whyNothingChanges(table, tap(false))).toContain("untapped already");
    expect([whyNothingChanges(table, tap(true)), whyNothingChanges(tapped, tap(false))]).toEqual([undefined, undefined]);
  });
  it("stays with a card that's moved, into a graveyard too", () => {
    const to = middle(graveyardBounds(0));
    expect(cardOn(apply(tapped, { kind: "move card", ...once, to, pointer: to }), bolt)).toMatchObject({ tapped: true, at: to });
  });
  it("leaves a card in the hand that holds it", () => {
    const { at } = cardOn(table, bolt);
    expect(heldCard(tapped, { ...once, from: at })).toMatchObject({ tapped: true });
  });
});

it("a card brought to the front lies on top, and is otherwise the same; once there, nothing changes", () => {
  const table = aTable();
  const toFront = (card: { instanceId: string }): PlayerAction => ({ kind: "bring card to front", card: card.instanceId, arrival: 1 });
  const after = apply(table, toFront(bolt));
  expect([...after.cards.keys()]).toEqual([commander.instanceId, bolt.instanceId]);
  expect(cardOn(after, bolt)).toEqual(cardOn(table, bolt));
  expect(whyNothingChanges(table, toFront(bolt))).toBeUndefined();
  expect(whyNothingChanges(after, toFront(bolt))).toContain("in front already");
});

it("a moved card lies on top of the rest", () => {
  const table = aTable();
  expect([...table.cards.keys()].at(-1)).toBe(commander.instanceId);
  const after = apply(table, { kind: "move card", card: bolt.instanceId, arrival: 1, to: { x: 1, y: 1 }, pointer: { x: 1, y: 1 } });
  expect([...after.cards.keys()]).toEqual([commander.instanceId, bolt.instanceId]);
});

describe("the Stack is where cards come from, never where they go", () => {
  const table = aTable();
  const onTheStack = { x: 30, y: 30 };
  const move = (from: Table, to: { x: number; y: number }, pointer = to) => apply(from, { kind: "move card", card: bolt.instanceId, arrival: 1, to, pointer });
  const zoneOfBolt = (t: Table) => cardOn(t, bolt).zone?.kind ?? "bare table";

  it("a card that just arrived is on it", () => expect(zoneOfBolt(table)).toBe("stack"));
  it("a nudge within it leaves the card on it", () => expect(zoneOfBolt(move(table, onTheStack))).toBe("stack"));
  it("a card dropped there from the battlefield is still on the battlefield", () => {
    const onTheMat = move(table, middle(playmatBounds(0)));
    expect(zoneOfBolt(onTheMat)).toBe("playmat");
    expect(zoneOfBolt(move(onTheMat, onTheStack))).toBe("bare table");
  });
  it("the pointer decides whether a card has left it, not the card's middle", () => {
    expect(zoneOfBolt(move(table, { x: 540, y: 0 }, { x: 480, y: 0 }))).toBe("stack");
    expect(zoneOfBolt(move(table, { x: 480, y: 0 }, { x: 540, y: 0 }))).toBe("bare table");
  });
  it("of cards dropped together inside it, only those on it stay on it", () => {
    const onTheMat = apply(table, { kind: "move card", card: commander.instanceId, arrival: 1, to: middle(playmatBounds(0)), pointer: middle(playmatBounds(0)) });
    const both = [bolt, commander].map((c, i) => ({ card: cardOn(onTheMat, c), to: { x: 50 * i, y: 0 } }));
    const after = whatADropMeans(onTheMat, both, onTheStack).reduce(apply, onTheMat);
    expect([bolt, commander].map((c) => cardOn(after, c).zone)).toEqual([{ kind: "stack", seatId: null }, null]);
  });
  it("a card that leaves it for bare table and comes back is not on it", () => expect(zoneOfBolt(move(move(table, { x: 560, y: 0 }), onTheStack))).toBe("bare table"));
});

describe("the pointer decides which zone a card is in", () => {
  const table = aTable();
  const graveyard = graveyardBounds(0);
  const drop = (from: Table, card: { instanceId: string }, pointer: Point, to: Point) => whatADropMeans(from, [{ card: cardOn(from, card), to }], pointer).reduce(apply, from);

  it("held by its corner at the graveyard's edge, a card is where the pointer is, and lies where it was let go", () => {
    const inside = { x: graveyard.x + 2, y: graveyard.y + 2 };
    const outside = { x: graveyard.x - 2, y: graveyard.y + 2 };
    const fromItsBottomRight = ({ x, y }: Point) => ({ x: x - CARD_W / 2, y: y - CARD_H / 2 });
    const fromItsBottomLeft = ({ x, y }: Point) => ({ x: x + CARD_W / 2, y: y + CARD_H / 2 });
    expect(zoneAt(table, fromItsBottomRight(inside))?.kind).not.toBe("graveyard");
    expect(cardOn(drop(table, bolt, inside, fromItsBottomRight(inside)), bolt)).toMatchObject({ zone: { kind: "graveyard", seatId: ANN.seatId }, at: fromItsBottomRight(inside) });
    expect(zoneAt(table, fromItsBottomLeft(outside))?.kind).toBe("graveyard");
    expect(cardOn(drop(table, bolt, outside, fromItsBottomLeft(outside)), bolt).zone).toBeNull();
  });

  it("a card remembers its zone when a seat joins and lays one under it", () => {
    const tabletop = startSharedTabletop({ slug: "kitchen-1a2b3c4d", spine: { tell() {} }, reports: quiet });
    tabletop.seatJoins(ANN);
    tabletop.cardArrives(bolt);
    const onBareTable = drop(tabletop.table(), bolt, middle(graveyardBounds(1)), middle(graveyardBounds(1)));
    const zones = [{ kind: "graveyard" as const, seatId: BO.seatId, ...graveyardBounds(1) }];
    expect(cardOn(apply(onBareTable, { kind: "seat joins", seat: table.seats[1], zones }), bolt).zone).toBeNull();
  });

  const offset = fc.integer({ min: -6, max: 6 });
  /** Mostly about the edges of zones. */
  const pointer = fc.oneof(
    fc.tuple(fc.constantFrom(...table.zones), fc.constantFrom(0, 0.5, 1), fc.constantFrom(0, 0.5, 1), offset, offset).map(([z, across, down, dx, dy]) => ({ x: z.x + z.w * across + dx, y: z.y + z.h * down + dy })),
    fc.record({ x: fc.integer({ min: -1400, max: 1400 }), y: fc.integer({ min: -1600, max: 1600 }) })
  );
  const grab = fc.record({ x: fc.integer({ min: -CARD_W / 2, max: CARD_W / 2 }), y: fc.integer({ min: -CARD_H / 2, max: CARD_H / 2 }) });
  const drops = fc.array(fc.tuple(fc.constantFrom(bolt, commander), pointer, grab), { minLength: 1, maxLength: 8 });

  it("what glows is what the Spine hears, and each move starts from the zone the last one ended in", () =>
    fc.assert(
      fc.property(drops, (drops) => {
        let now = table;
        const lastHeard = new Map<string, unknown>();
        for (const [which, pointer, grab] of drops) {
          const card = now.cards.get(which.instanceId);
          if (!card) continue;
          const to = { x: pointer.x + grab.x, y: pointer.y + grab.y };
          const lit = litZone(now, card, pointer);
          const [action] = whatADropMeans(now, [{ card, to }], pointer);
          const { name, payload } = spineEnvelope(action, card, now, BO, "kitchen-1a2b3c4d", "44444444-4444-4444-8444-444444444444") as { name: string; payload: any };
          if (lit?.kind === "library") expect(name).toBe("card.returned");
          else if (lit) expect(payload.to.zone).toEqual({ kind: lit.kind, seat: lit.seatId });
          if (name === "card.moved") {
            if (lastHeard.has(which.instanceId)) expect(payload.from).toEqual(lastHeard.get(which.instanceId));
            lastHeard.set(which.instanceId, payload.to);
            expect(payload.to).toMatchObject(to);
          }
          now = apply(now, action);
        }
      })
    ));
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
    const { initiator, significance, payload } = tell({ kind: "move card", card: bolt.instanceId, arrival: 1, to, pointer: to }, bolt);
    expect(initiator).toEqual({ seatId: "bo-1", playerName: "Bo" });
    expect(significance).toBe("domain");
    expect(payload).toMatchObject({ owner: "ann-1", gameCardIndex: 4, from: { zone: { kind: "stack" } }, to: { ...to, zone: { kind: "playmat", seat: "ann-1" } } });
  });

  it("a nudge within the Stack is physical; a drop there from a graveyard lands on the battlefield", () => {
    const nudge = tell({ kind: "move card", card: bolt.instanceId, arrival: 1, to: { x: 30, y: 30 }, pointer: { x: 30, y: 30 } }, bolt);
    expect([nudge.significance, nudge.payload]).toEqual(["physical", expect.objectContaining({ to: { x: 30, y: 30, zone: { kind: "stack" } } })]);

    const inTheGraveyard = apply(table, { kind: "move card", card: bolt.instanceId, arrival: 1, to: middle(graveyardBounds(0)), pointer: middle(graveyardBounds(0)) });
    const back = spineEnvelope({ kind: "move card", card: bolt.instanceId, arrival: 1, to: { x: 30, y: 30 }, pointer: { x: 30, y: 30 } }, cardOn(inTheGraveyard, bolt), inTheGraveyard, BO, "kitchen-1a2b3c4d", "44444444-4444-4444-8444-444444444444");
    expect([back.significance, back.payload]).toEqual(["domain", expect.objectContaining({ from: expect.objectContaining({ zone: { kind: "graveyard", seat: "ann-1" } }), to: { x: 30, y: 30, zone: null } })]);
  });

  it("a commander's move leaves out the index it doesn't have", () =>
    expect(tell({ kind: "move card", card: commander.instanceId, arrival: 1, to: { x: 0, y: 0 }, pointer: { x: 0, y: 0 } }, commander).payload).not.toHaveProperty("gameCardIndex"));

  it("a return names who returned it, and whose library takes it", () => {
    const { name, initiator, payload } = tell({ kind: "return card", card: bolt.instanceId, arrival: 1 }, bolt);
    expect([name, initiator.playerName, payload]).toEqual(["card.returned", "Bo", expect.objectContaining({ seat: "ann-1", gameCardIndex: 4, fromZone: "stack" })]);
  });

  it.each<[string, PlayerAction, string]>([
    ["a tap", { kind: "tap card", card: bolt.instanceId, arrival: 1, tapped: true }, "card.tapped domain"],
    ["an untap", { kind: "tap card", card: bolt.instanceId, arrival: 1, tapped: false }, "card.untapped domain"],
    ["a card brought to the front", { kind: "bring card to front", card: bolt.instanceId, arrival: 1 }, "card.brought-to-front physical"],
  ])("%s names the player who did it, the card's owner, and the zone it's in", (_, action, expected) => {
    const { name, significance, initiator, payload } = tell(action, bolt);
    expect(`${name} ${significance}`).toBe(expected);
    expect(initiator).toEqual({ seatId: "bo-1", playerName: "Bo" });
    expect(payload).toEqual({ card: { cardDefinitionId: bolt.cardDefinitionId, instanceId: bolt.instanceId }, owner: "ann-1", gameCardIndex: 4, zone: { kind: "stack" } });
    const onBareTable = { ...cardOn(table, commander), zone: null };
    const commanders = spineEnvelope({ ...action, card: commander.instanceId }, onBareTable, table, BO, "kitchen-1a2b3c4d", "44444444-4444-4444-8444-444444444444");
    expect(validateIncomingEvent(commanders, name)).toMatchObject({ ok: true });
    expect(commanders.payload).toEqual({ card: expect.anything(), owner: "ann-1", zone: null });
    for (const wrong of [{ face: "front" }, { zone: undefined }]) expect(validateIncomingEvent(JSON.parse(JSON.stringify({ ...commanders, payload: { ...commanders.payload, ...wrong } })), name).ok).toBe(false);
  });

  it("a move that shows a face breaks the contract", () => {
    const envelope = tell({ kind: "move card", card: bolt.instanceId, arrival: 1, to: { x: 0, y: 0 }, pointer: { x: 0, y: 0 } }, bolt);
    expect(validateIncomingEvent({ ...envelope, payload: { ...envelope.payload, face: "front" } }, "card.moved").ok).toBe(false);
  });
});

describe("reading what a tab sent", () => {
  it.each([
    ["not JSON", "{"],
    ["no type", "{}"],
    ["an action that isn't one", JSON.stringify({ type: "act", n: 1, action: { kind: "steal card", card: "x", arrival: 1 } })],
    ["a move to nowhere", JSON.stringify({ type: "act", n: 1, action: { kind: "move card", card: "x", arrival: 1, to: { x: null, y: 2 }, pointer: { x: 1, y: 2 } } })],
    ["a move that doesn't say where the pointer was", JSON.stringify({ type: "act", n: 1, action: { kind: "move card", card: "x", arrival: 1, to: { x: 1, y: 2 } } })],
    ["a tap that doesn't say which way", JSON.stringify({ type: "act", n: 1, action: { kind: "tap card", card: "x", arrival: 1 } })],
    ["a hold with no grab", JSON.stringify({ type: "cursor", at: { x: 1, y: 2 }, holding: { card: "x", arrival: 1, from: { x: 1, y: 2 } } })],
    ["a server's action", JSON.stringify({ type: "act", n: 1, action: { kind: "card taken back", card: "x", arrival: 1 } })],
  ])("%s is malformed", (_, text) => expect(parseClientMessage(text)).toEqual({ type: "malformed" }));

  it("another version is out of date, and its gap still gets read", () => {
    const missed = { expected: 3, got: 5, retried: false, noticedBy: "pong" };
    expect(parseClientMessage(JSON.stringify({ type: "hello", protocol: 99, missed }))).toEqual({ type: "out of date", missed });
  });
  it.each([{ kind: "tap card", tapped: false }, { kind: "bring card to front" }])("$kind is an action", (kind) => {
    const message = { type: "act", n: 1, action: { ...kind, card: "x", arrival: 1 } };
    expect(parseClientMessage(JSON.stringify(message))).toEqual(message);
  });
  it("a cursor says what its player holds, or nothing", () => {
    const holding = { card: "x", arrival: 1, from: { x: 5, y: 6 }, grab: { x: -3, y: 4 } };
    expect(parseClientMessage(JSON.stringify({ type: "cursor", at: { x: 1, y: 2 }, holding }))).toEqual({ type: "cursor", at: { x: 1, y: 2 }, holding });
    expect(parseClientMessage(JSON.stringify({ type: "cursor", at: { x: 1, y: 2 } }))).toEqual({ type: "cursor", at: { x: 1, y: 2 } });
  });
  it("a bad traceparent doesn't matter", () =>
    expect(parseClientMessage(JSON.stringify({ type: "act", n: 1, action: { kind: "return card", card: "x", arrival: 1 }, traceparent: 7 }))).toMatchObject({ type: "act", traceparent: undefined }));
});
