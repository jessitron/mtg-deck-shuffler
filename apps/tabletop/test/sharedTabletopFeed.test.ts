import { afterEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { startSharedTabletop } from "../src/server/sharedTabletop/tableServer";
import { startSpineFeed } from "../src/server/sharedTabletop/spineFeed";
import { commandZoneBounds, graveyardBounds } from "../src/server/cardLayout";
import { contains, type Card } from "../src/shared/sharedTabletop/table";

const SLUG = "kitchen-1a2b3c4d";
const ANN = "ann-1";
const FRONT = "https://example.com/front.jpg";
const BACK = "https://example.com/back.jpg";

const event = (name: string, payload: object, more: object = {}) => ({
  id: randomUUID(),
  tableId: SLUG,
  name,
  occurredAt: new Date().toISOString(),
  initiator: { seatId: ANN, playerName: "Ann" },
  occurredIn: "shuffler",
  origin: "shuffler.playCardSubmit",
  significance: "domain",
  schemaVersion: 2,
  payload,
  ...more,
});
const seatJoined = (payload: object = {}) => event("seat.joined", { deckName: "Blame Game", ...payload });
const aCard = (more: object = {}) => ({
  card: { cardDefinitionId: randomUUID(), instanceId: randomUUID() },
  cardName: "Delver of Secrets",
  face: "front",
  frontImageUrl: FRONT,
  backImageUrl: null,
  owner: ANN,
  isCommander: false,
  gameCardIndex: 4,
  ...more,
});
const aCommander = (more: object = {}) => ({ card: { cardDefinitionId: randomUUID(), instanceId: randomUUID() }, cardName: "Esika", frontImageUrl: FRONT, backImageUrl: BACK, ...more });

function aFeed() {
  const table = startSharedTabletop({ slug: SLUG, spine: { tell() {} }, reports: { info() {}, warn() {}, error() {} } });
  return { table, feed: startSpineFeed(SLUG, table), cards: () => [...table.table().cards.values()] };
}
function annSeated(look: object = {}) {
  const it = aFeed();
  expect(it.feed.seatJoined(seatJoined(look), 0)).toEqual({ outcome: "seated" });
  return it;
}

describe("a seat joins", () => {
  it("brings its player, deck and look", () => {
    const { table } = annSeated({ playmatImageUrl: "https://example.com/mat.jpg", cardBackImageUrl: "https://example.com/cardback.jpg", primaryColor: "#ffffff", secondaryColor: "#112233" });
    expect(table.table().seats).toEqual([
      expect.objectContaining({ seatId: ANN, playerName: "Ann", deckName: "Blame Game", playmatImageUrl: "https://example.com/mat.jpg", cardBackImageUrl: "https://example.com/cardback.jpg", sleeveColor: null, primaryColor: "#ffffff", secondaryColor: "#112233" }),
    ]);
    expect(table.table().zones.filter((z) => z.seatId === ANN)).toHaveLength(5);
  });

  it("a sleeve wins over a card back", () =>
    expect(annSeated({ cardBackImageUrl: "https://example.com/cardback.jpg", sleeveColor: "#00ff00" }).table.table().seats[0]).toMatchObject({ sleeveColor: "#00ff00", cardBackImageUrl: null }));

  it("lays its commanders in the command zone, front and face up, with their backs", () => {
    const { table, cards } = annSeated({ commanders: [aCommander(), aCommander({ backImageUrl: null })] });
    expect(cards()).toEqual([
      expect.objectContaining({ isCommander: true, face: "front", faceDown: false, gameCardIndex: null, backImageUrl: BACK, owner: ANN, zone: { kind: "command", seatId: ANN } }),
      expect.objectContaining({ isCommander: true, backImageUrl: null }),
    ]);
    const [one, two] = cards();
    for (const c of [one, two]) expect(c.zone?.kind).toBe("command");
    expect(two.at.x).toBeGreaterThan(one.at.x);
    expect(contains({ kind: "command", seatId: ANN, ...commandZoneBounds(0) }, one.at)).toBe(true);
  });

  it("a seat that's here already is left alone, whatever deck it brings", () => {
    const { feed, table, cards } = annSeated();
    expect(feed.seatJoined(seatJoined({ deckName: "Another", commanders: [aCommander()] }), 0)).toEqual({ outcome: "already seated" });
    expect([table.table().seats[0].deckName, cards()]).toEqual(["Blame Game", []]);
  });

  it("without its seat id is invalid", () => expect(aFeed().feed.seatJoined({ ...seatJoined(), initiator: { playerName: "Ann" } }, 0).outcome).toBe("invalid"));
});

describe("a card arrives", () => {
  it.each([
    ["card.played", "front", null, "stack", false],
    ["card.played", "back", BACK, "stack", false],
    ["card.played-face-down", "back", BACK, "stack", true],
    ["card.discarded", "back", BACK, "graveyard", false],
  ])("%s showing its %s", (name, face, backImageUrl, zone, faceDown) => {
    const { feed, table, cards } = annSeated();
    const played = aCard({ face, backImageUrl });
    expect(feed.hear(event(name, played))).toEqual({ outcome: "landed" });
    const [card] = cards();
    expect(card).toMatchObject({ instanceId: played.card.instanceId, cardDefinitionId: played.card.cardDefinitionId, cardSource: "scryfall", cardName: "Delver of Secrets", face, faceDown, frontImageUrl: FRONT, backImageUrl, owner: ANN, isCommander: false, gameCardIndex: 4 });
    expect(card.zone?.kind).toBe(zone);
  });

  it("a custom card keeps its source", () => {
    const { feed, cards } = annSeated();
    feed.hear(event("card.played", aCard({ card: { cardDefinitionId: randomUUID(), instanceId: randomUUID(), cardSource: "archidekt-custom" }, backImageUrl: BACK })));
    expect(cards()[0]).toMatchObject({ cardSource: "archidekt-custom", backImageUrl: BACK });
  });

  it("discards step along the graveyard", () => {
    const { feed, cards } = annSeated();
    feed.hear(event("card.discarded", aCard()));
    feed.hear(event("card.discarded", aCard()));
    const [one, two] = cards();
    expect(two.at.x).toBeGreaterThan(one.at.x);
    expect(contains({ kind: "graveyard", seatId: ANN, ...graveyardBounds(0) }, two.at)).toBe(true);
  });

  it("one that beats its seat says so, and can come again", () => {
    const { feed, cards } = aFeed();
    const early = event("card.played", aCard());
    expect(feed.hear(early)).toEqual({ outcome: "no seat" });
    feed.seatJoined(seatJoined(), 0);
    expect(feed.hear(early)).toEqual({ outcome: "landed" });
    expect(cards()).toHaveLength(1);
  });
});

describe("a card goes back", () => {
  const returned = (card: Card, more: object) => event("card.returned", { card: { cardDefinitionId: card.cardDefinitionId, instanceId: card.instanceId }, gameCardIndex: 4, seat: ANN }, more);
  function withACard() {
    const it = annSeated();
    const played = event("card.played", aCard());
    it.feed.hear(played);
    return { ...it, played, card: it.cards()[0] };
  }

  it("when the Shuffler takes it", () => {
    const { feed, card, cards } = withACard();
    expect(feed.hear(returned(card, {}))).toEqual({ outcome: "taken back" });
    expect(cards()).toEqual([]);
  });

  it("when a player returns it on the tldraw page, which doesn't say which arrival of the card", () => {
    const { feed, card, cards } = withACard();
    const event = returned(card, { occurredIn: "tabletop", origin: "tabletop.cardShapeHook" });
    delete (event.payload as any).card.instanceId;
    expect(feed.hear(event)).toEqual({ outcome: "taken back" });
    expect(cards()).toEqual([]);
  });

  it("the shared tabletop's own return comes round again, and means nothing: the card may have been played since", () => {
    const { feed, card, cards } = withACard();
    expect(feed.hear(returned(card, { occurredIn: "tabletop", origin: "tabletop.shared" }))).toEqual({ outcome: "echo" });
    expect(cards()).toHaveLength(1);
  });

  it("an old card.played, told again, doesn't bring it back", () => {
    const { feed, card, played, cards } = withACard();
    feed.hear(returned(card, {}));
    expect(feed.hear(played)).toEqual({ outcome: "repeated" });
    expect(cards()).toEqual([]);
  });
});

it("an event the contract refuses is invalid, and one the shared tabletop doesn't use is passed over", () => {
  const { feed } = annSeated();
  expect(feed.hear(event("card.played", { nonsense: true }))).toMatchObject({ outcome: "invalid", why: expect.stringContaining("payload") });
  expect(feed.hear(event("card.played", aCard(), { tableId: "elsewhere-1a2b3c4d" }))).toMatchObject({ outcome: "invalid" });
  expect(feed.hear(event("card.moved", {}))).toEqual({ outcome: "not used" });
});
