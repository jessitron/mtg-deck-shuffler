import { whatADropMeans, zoneAt, type Card, type CardOnce, type Point, type Table, type Zone } from "../../shared/sharedTabletop/table";
import { toTable, type View } from "./view";

/** A card under a player's finger. It's a drag once the pointer has gone far enough; until then, a click. */
export interface Hold extends CardOnce {
  readonly pointerId: number;
  readonly pressedAt: Point;
  /** On screen, so the card keeps up when the view moves under it. */
  readonly pointer: Point;
  /** From the pointer to the card's centre, in table units. */
  readonly grab: Point;
  readonly dragging: boolean;
  readonly farEnoughPx: number;
}

const FAR_ENOUGH_PX = 4;
const FAR_ENOUGH_TOUCH_PX = 6;

export function takeHold(card: Card, view: View, pointer: Point, { pointerId, touch }: { pointerId: number; touch: boolean }): Hold {
  const at = toTable(view, pointer);
  return {
    card: card.instanceId,
    arrival: card.arrival,
    pointerId,
    pressedAt: pointer,
    pointer,
    grab: { x: card.at.x - at.x, y: card.at.y - at.y },
    dragging: false,
    farEnoughPx: touch ? FAR_ENOUGH_TOUCH_PX : FAR_ENOUGH_PX,
  };
}

export function moveHold(hold: Hold, pointer: Point): Hold {
  const { pressedAt, farEnoughPx } = hold;
  return { ...hold, pointer, dragging: hold.dragging || Math.hypot(pointer.x - pressedAt.x, pointer.y - pressedAt.y) > farEnoughPx };
}

/** Where the pointer is on the table, and where the card's centre would land. */
export function whereItIs(hold: Hold, view: View): { pointer: Point; to: Point } {
  const pointer = toTable(view, hold.pointer);
  return { pointer, to: { x: pointer.x + hold.grab.x, y: pointer.y + hold.grab.y } };
}

/** The zone that lights up under a dragged card. The Stack never does: nothing can be put there. */
export function litZone(table: Table, card: Card, { pointer, to }: { pointer: Point; to: Point }): Zone | null {
  const zone = zoneAt(table, pointer);
  if (zone?.kind === "library") return whatADropMeans(table, [{ card, to }], pointer)[0].kind === "return card" ? zone : null;
  if (zone?.kind === "command") return card.isCommander && card.owner === zone.seatId && zoneAt(table, to) === zone ? zone : null;
  return zone;
}
