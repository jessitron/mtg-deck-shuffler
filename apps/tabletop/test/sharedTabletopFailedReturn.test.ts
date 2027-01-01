import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  CARD_H,
  CARD_W,
  commandZoneBounds,
  exileBounds,
  GAP,
  graveyardBounds,
  libraryBounds,
  lifeCounterPosition,
  MAX_SEATS,
  PLAYMAT_W,
  playmatBounds,
  stackBounds,
  type Bounds,
} from "../src/server/cardLayout";
import { nearTheLibrary } from "../src/server/sharedTabletop/tableServer";

const aSeat = fc.integer({ min: 0, max: MAX_SEATS - 1 });
const libraryOf = (seat: number) => ({ kind: "library" as const, seatId: `seat-${seat}`, ...libraryBounds(seat) });
const cardPutBack = (seat: number): Bounds => {
  const middle = nearTheLibrary(libraryOf(seat));
  return { x: middle.x - CARD_W / 2, y: middle.y - CARD_H / 2, w: CARD_W, h: CARD_H };
};
const tapped = ({ x, y, w, h }: Bounds): Bounds => ({ x: x + (w - h) / 2, y: y + (h - w) / 2, w: h, h: w });
const overlap = (a: Bounds, b: Bounds) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const middle = ({ x, y, w, h }: Bounds) => ({ x: x + w / 2, y: y + h / 2 });

describe("where a card lands when its return fails", () => {
  it("is on nobody's playmat and in no zone, tapped or not, whoever it belongs to and whoever sits there", () => {
    fc.assert(
      fc.property(aSeat, aSeat, fc.boolean(), (owner, anyone, isTapped) => {
        const card = isTapped ? tapped(cardPutBack(owner)) : cardPutBack(owner);
        const zones = [playmatBounds, libraryBounds, commandZoneBounds, graveyardBounds, exileBounds].map((bounds) => bounds(anyone));
        for (const zone of [stackBounds(), ...zones]) expect(overlap(card, zone), JSON.stringify({ card, zone })).toBe(false);
      })
    );
  });

  it("leaves the line with the player's name and life total readable", () => {
    fc.assert(
      fc.property(aSeat, aSeat, (owner, anyone) => {
        const mat = playmatBounds(anyone);
        const { y } = lifeCounterPosition(anyone);
        expect(overlap(cardPutBack(owner), { x: mat.x, y, w: PLAYMAT_W, h: mat.y - y })).toBe(false);
      })
    );
  });

  it("is nearer to its own library than to anyone else's", () => {
    fc.assert(
      fc.property(aSeat, aSeat, (owner, other) => {
        fc.pre(owner !== other);
        const card = middle(cardPutBack(owner));
        const distanceTo = (seat: number) => Math.hypot(card.x - middle(libraryBounds(seat)).x, card.y - middle(libraryBounds(seat)).y);
        expect(distanceTo(owner)).toBeLessThan(distanceTo(other));
      })
    );
  });

  it("is just above the library when that spot is clear", () => {
    for (const seat of [1, 2]) expect(cardPutBack(seat)).toMatchObject({ x: libraryBounds(seat).x, y: libraryBounds(seat).y - GAP - CARD_H });
  });
});
