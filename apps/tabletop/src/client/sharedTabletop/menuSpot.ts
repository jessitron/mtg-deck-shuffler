import type { Card, Point } from "../../shared/sharedTabletop/table";
import { CARD_H, CARD_W } from "../../shared/cardSize";
import { toScreen, type View } from "./view";

interface Size {
  readonly w: number;
  readonly h: number;
}

/** On screen. */
export interface Box extends Size {
  readonly left: number;
  readonly top: number;
}

export interface Line {
  /** The middle of the card. */
  readonly to: Point;
  /** The middle of the menu, which covers this end. */
  readonly from: Point;
}

/** How much of its card a menu covers, each way. No more than the menu's border and padding, so the pointer never lands on an item. */
const OVER_THE_CARD_PX = 12;

const middleOf = ({ left, top, w, h }: Box): Point => ({ x: left + w / 2, y: top + h / 2 });

export function cardOnScreen({ at, tapped }: Pick<Card, "at" | "tapped">, view: View): Box {
  const [w, h] = (tapped ? [CARD_H, CARD_W] : [CARD_W, CARD_H]).map((length) => length * view.scale);
  const { x, y } = toScreen(view, at);
  return { left: x - w / 2, top: y - h / 2, w, h };
}

/** Negative when they're apart. */
export function overlap(a: Box, b: Box): Size {
  return {
    w: Math.min(a.left + a.w, b.left + b.w) - Math.max(a.left, b.left),
    h: Math.min(a.top + a.h, b.top + b.h) - Math.max(a.top, b.top),
  };
}

/** A corner of the menu is at the pointer: the top left one, unless the menu would hang off the page. From there it moves over the card, if it covers too little of it. */
export function menuSpot(pointer: Point, menu: Size, page: Size, card: Box): { left: number; top: number } {
  const along = (at: number, length: number, limit: number, cardStart: number, cardLength: number) => {
    const corner = at + length <= limit ? at : Math.max(0, at - length);
    const [from, to] = [Math.max(0, cardStart), Math.min(limit, cardStart + cardLength)];
    const over = Math.min(OVER_THE_CARD_PX, to - from);
    return Math.max(0, Math.min(Math.max(corner, from + over - length), to - over));
  };
  return { left: along(pointer.x, menu.w, page.w, card.left, card.w), top: along(pointer.y, menu.h, page.h, card.top, card.h) };
}

/** When the menu covers little of its card, or none of it, this shows which card it's for. */
export function lineToTheCard(menu: Box, card: Box): Line | undefined {
  const to = middleOf(card);
  const over = overlap(menu, card);
  const coversTheMiddle = to.x >= menu.left && to.x <= menu.left + menu.w && to.y >= menu.top && to.y <= menu.top + menu.h;
  // A whisker less: the menu was placed by the same number.
  if (coversTheMiddle || Math.min(over.w, over.h) > OVER_THE_CARD_PX - 1) return undefined;
  return { to, from: middleOf(menu) };
}
