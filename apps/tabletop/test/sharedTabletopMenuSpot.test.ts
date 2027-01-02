import { describe, expect, it } from "vitest";
import { cardOnScreen, lineToTheCard, menuSpot, overlap, type Box } from "../src/client/sharedTabletop/menuSpot";
import { toScreen, wholeTable, type View } from "../src/client/sharedTabletop/view";

describe("where a card's menu opens", () => {
  const menu = { w: 180, h: 140 };
  const page = { w: 1280, h: 720 };
  const card: Box = { left: 380, top: 280, w: 100, h: 140 };
  const around = (x: number, y: number): Box => ({ left: x - 50, top: y - 70, w: 100, h: 140 });
  it.each([
    ["at the pointer", { x: 400, y: 300 }, card, { left: 400, top: 300 }],
    ["to the left of it, near the right edge", { x: 1200, y: 300 }, around(1200, 300), { left: 1020, top: 300 }],
    ["above it, near the bottom", { x: 400, y: 700 }, around(400, 700), { left: 400, top: 560 }],
    ["a little over the card, from a press on its far corner", { x: 479, y: 419 }, card, { left: 468, top: 408 }],
  ])("%s", (_, pointer, card, expected) => expect(menuSpot(pointer, menu, page, card)).toEqual(expected));

  it("lies over the card, wherever the player presses it, and stays on the page", () => {
    for (const scale of [0.05, 0.23, 1, 4]) for (const [w, h] of [[170, 238], [238, 170]]) {
      const size = { w: w * scale, h: h * scale };
      for (const middle of [{ x: 0, y: 0 }, { x: 640, y: 360 }, { x: 1275, y: 715 }, { x: 100, y: 700 }]) {
        const card: Box = { left: middle.x - size.w / 2, top: middle.y - size.h / 2, ...size };
        for (const across of [0.01, 0.5, 0.99]) for (const down of [0.01, 0.5, 0.99]) {
          const pointer = { x: card.left + across * size.w, y: card.top + down * size.h };
          if (pointer.x < 0 || pointer.y < 0 || pointer.x > page.w || pointer.y > page.h) continue;
          const spot = { ...menuSpot(pointer, menu, page, card), ...menu };
          const seen = { w: Math.min(page.w, card.left + size.w) - Math.max(0, card.left), h: Math.min(page.h, card.top + size.h) - Math.max(0, card.top) };
          const over = overlap(spot, card);
          const where = JSON.stringify({ scale, pointer, card, spot });
          expect(over.w, where).toBeGreaterThanOrEqual(Math.min(12, seen.w) - 1e-6);
          expect(over.h, where).toBeGreaterThanOrEqual(Math.min(12, seen.h) - 1e-6);
          expect(spot.left >= 0 && spot.top >= 0 && spot.left + menu.w <= page.w && spot.top + menu.h <= page.h, where).toBe(true);
          const inside = [pointer.x - spot.left, spot.left + menu.w - pointer.x, pointer.y - spot.top, spot.top + menu.h - pointer.y];
          expect(Math.min(...inside), `${where}: the pointer is on no item`).toBeLessThanOrEqual(13);
        }
      }
    }
  });
  it("never off the page, however small", () => expect(menuSpot({ x: 90, y: 60 }, menu, { w: 150, h: 100 }, around(90, 60))).toEqual({ left: 0, top: 0 }));
});

describe("the line from a menu to its card", () => {
  const view: View = { x: 0, y: 0, scale: 1 };
  const menuAt = (left: number, top: number): Box => ({ left, top, w: 180, h: 140 });
  const card = cardOnScreen({ at: { x: 300, y: 300 }, tapped: false }, view);

  it("there's none while the menu lies over the card", () => {
    expect(lineToTheCard(menuAt(300, 300), card)).toBeUndefined();
    expect(lineToTheCard(menuAt(370, 400), card)).toBeUndefined();
  });
  it("goes to the exact middle of the card, when the menu is off it or only brushes it", () => {
    for (const left of [500, 380]) expect(lineToTheCard(menuAt(left, 300), card)).toMatchObject({ to: { x: 300, y: 300 } });
  });
  it("there's one when a tap turns the card away from under the menu", () => {
    const above = menuAt(300, 50);
    expect(lineToTheCard(above, cardOnScreen({ at: { x: 300, y: 300 }, tapped: false }, { ...view }))).toMatchObject({ to: { x: 300, y: 300 } });
    const overTheTop = menuAt(300, 60);
    expect([false, true].map((tapped) => lineToTheCard(overTheTop, cardOnScreen({ at: { x: 300, y: 300 }, tapped }, view)) !== undefined)).toEqual([false, true]);
  });
  it("a card's box on the screen follows the zoom, and a tapped one lies on its side", () => {
    const view = wholeTable(1280, 720);
    const at = { x: 100, y: -50 };
    const [upright, tapped] = [false, true].map((tapped) => cardOnScreen({ at, tapped }, view));
    expect([upright.w, upright.h]).toEqual([tapped.h, tapped.w]);
    for (const box of [upright, tapped]) {
      expect(box.left + box.w / 2).toBeCloseTo(toScreen(view, at).x);
      expect(box.top + box.h / 2).toBeCloseTo(toScreen(view, at).y);
    }
  });
});
