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
import { WHOLE_TABLE } from "../src/client/sharedTabletop/view";
import { placeForARefusedCard, placesNearTheLibrary } from "../src/server/sharedTabletop/tableServer";

const aSeat = fc.integer({ min: 0, max: MAX_SEATS - 1 });
const libraryOf = (seat: number) => ({ kind: "library" as const, seatId: `seat-${seat}`, ...libraryBounds(seat) });
const PLACES = 10;
const aPlace = fc.integer({ min: 0, max: PLACES - 1 });
const cardPutBack = (seat: number, nth = 0): Bounds => {
  const middle = placesNearTheLibrary(libraryOf(seat))[nth];
  return { x: middle.x - CARD_W / 2, y: middle.y - CARD_H / 2, w: CARD_W, h: CARD_H };
};
const tapped = ({ x, y, w, h }: Bounds): Bounds => ({ x: x + (w - h) / 2, y: y + (h - w) / 2, w: h, h: w });
const overlap = (a: Bounds, b: Bounds) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const contains = (b: Bounds, p: { x: number; y: number }) => p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h;
const middle = ({ x, y, w, h }: Bounds) => ({ x: x + w / 2, y: y + h / 2 });

describe("where a card lands when its return fails", () => {
  it("is on nobody's playmat and in no zone, tapped or not, whoever it belongs to and whoever sits there", () => {
    fc.assert(
      fc.property(aSeat, aSeat, aPlace, fc.boolean(), (owner, anyone, nth, isTapped) => {
        const card = isTapped ? tapped(cardPutBack(owner, nth)) : cardPutBack(owner, nth);
        const zones = [playmatBounds, libraryBounds, commandZoneBounds, graveyardBounds, exileBounds].map((bounds) => bounds(anyone));
        for (const zone of [stackBounds(), ...zones]) expect(overlap(card, zone), JSON.stringify({ card, zone })).toBe(false);
      })
    );
  });

  it("leaves the line with the player's name and life total readable", () => {
    fc.assert(
      fc.property(aSeat, aSeat, aPlace, (owner, anyone, nth) => {
        const mat = playmatBounds(anyone);
        const { y } = lifeCounterPosition(anyone);
        expect(overlap(cardPutBack(owner, nth), { x: mat.x, y, w: PLAYMAT_W, h: mat.y - y })).toBe(false);
      })
    );
  });

  it("is nearer to its own library than to anyone else's", () => {
    fc.assert(
      fc.property(aSeat, aSeat, aPlace, (owner, other, nth) => {
        fc.pre(owner !== other);
        const card = middle(cardPutBack(owner, nth));
        const distanceTo = (seat: number) => Math.hypot(card.x - middle(libraryBounds(seat)).x, card.y - middle(libraryBounds(seat)).y);
        expect(distanceTo(owner)).toBeLessThan(distanceTo(other));
      })
    );
  });

  it("is just above the library when that spot is clear", () => {
    for (const seat of [1, 2]) expect(cardPutBack(seat)).toMatchObject({ x: libraryBounds(seat).x, y: libraryBounds(seat).y - GAP - CARD_H });
  });

  it("shows an edge of every card there, upright or tapped, in one line away from the middle of the table", () => {
    for (let seat = 0; seat < MAX_SEATS; seat++) {
      const places = Array.from({ length: PLACES }, (_, nth) => cardPutBack(seat, nth));
      expect(placesNearTheLibrary(libraryOf(seat))).toHaveLength(PLACES);
      expect(new Set(places.map(({ y }) => y)).size).toBe(1);
      const steps = places.slice(1).map(({ x }, i) => x - places[i].x);
      expect(new Set(steps)).toEqual(new Set([Math.sign(places[0].x) * 36]));
    }
  });

  it("leaves every card there a part to press, as cards come and go, until the last place is taken", () => {
    const step = fc.oneof({ weight: 3, arbitrary: fc.record({ tapped: fc.boolean() }) }, { weight: 1, arbitrary: fc.record({ leaves: fc.nat() }) });
    fc.assert(
      fc.property(aSeat, fc.array(step, { maxLength: 25 }), (seat, steps) => {
        const places = placesNearTheLibrary(libraryOf(seat));
        const lying: Array<{ at: { x: number; y: number }; box: Bounds }> = [];
        for (const s of steps) {
          if ("leaves" in s) {
            lying.splice(s.leaves % (lying.length || 1), 1);
            continue;
          }
          if (lying.some(({ at }) => at.x === places[PLACES - 1].x)) return;
          const at = placeForARefusedCard(places, lying.map((c) => c.at)).at;
          const box = { x: at.x - CARD_W / 2, y: at.y - CARD_H / 2, w: CARD_W, h: CARD_H };
          lying.push({ at, box: s.tapped ? tapped(box) : box });
          for (const [i, { box }] of lying.entries()) {
            const shows = [0.01, 0.1, 0.5, 0.9, 0.99].some((across) => [0.01, 0.5, 0.99].some((down) => lying.slice(i + 1).every((above) => !contains(above.box, { x: box.x + across * box.w, y: box.y + down * box.h }))));
            expect(shows, `card ${i} of ${JSON.stringify(lying)}`).toBe(true);
          }
        }
      })
    );
  });

  it("stays in the opening view from side to side", () => {
    for (let seat = 0; seat < MAX_SEATS; seat++) for (let nth = 0; nth < PLACES; nth++) expect(Math.abs(middle(cardPutBack(seat, nth)).x) + CARD_W / 2).toBeLessThanOrEqual(WHOLE_TABLE.w / 2);
  });
});
