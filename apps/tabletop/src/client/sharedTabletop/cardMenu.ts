import { canTransform, type Card, type PlayerAction, type Point } from "../../shared/sharedTabletop/table";

export interface MenuItem {
  /** Stays the same while the label changes, so a press and its release land on one button. */
  readonly id: "transform" | "turn over" | "tap";
  readonly label: string;
  readonly action: PlayerAction;
}

/** What a player can do to this card from its menu, as they see it now. */
export function menuItems(card: Card): MenuItem[] {
  const once = { card: card.instanceId, arrival: card.arrival };
  const transform: MenuItem = { id: "transform", label: "Transform", action: { kind: "transform card", ...once, face: card.face === "front" ? "back" : "front" } };
  return [
    ...(canTransform(card) ? [transform] : []),
    { id: "turn over", label: card.faceDown ? "Turn face up" : "Turn face down", action: { kind: "turn card over", ...once, faceDown: !card.faceDown } },
    { id: "tap", label: card.tapped ? "Untap" : "Tap", action: { kind: "tap card", ...once, tapped: !card.tapped } },
  ];
}

interface Size {
  readonly w: number;
  readonly h: number;
}

/** A corner of the menu is at the pointer: the top left one, unless the menu would hang off the page. */
export function menuSpot(pointer: Point, menu: Size, page: Size): { left: number; top: number } {
  const fit = (at: number, length: number, limit: number) => (at + length <= limit ? at : Math.max(0, at - length));
  return { left: fit(pointer.x, menu.w, page.w), top: fit(pointer.y, menu.h, page.h) };
}
