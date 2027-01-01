import { heldCard, type Cursor, type Holding } from "../../shared/sharedTabletop/protocol";
import { whatADropMeans, zoneAt, type Card, type Point, type Table, type Zone } from "../../shared/sharedTabletop/table";
import { toTable, type View } from "./view";

/** A card under a player's finger. It's a drag once the pointer has gone far enough; until then, a click. */
export interface Hold extends Holding {
  readonly pointerId: number;
  /** The card as the player saw it when they pressed. */
  readonly pressed: Card;
  readonly pressedAt: Point;
  /** On screen, so the card keeps up when the view moves under it. */
  readonly pointer: Point;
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
    from: card.at,
    pointerId,
    pressed: card,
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

const centre = (pointer: Point, grab: Point): Point => ({ x: pointer.x + grab.x, y: pointer.y + grab.y });

/** Where the pointer is on the table, and where the card's centre would land. */
export function whereItIs(hold: Hold, view: View): { pointer: Point; to: Point } {
  const pointer = toTable(view, hold.pointer);
  return { pointer, to: centre(pointer, hold.grab) };
}

/** For a span about a card the player couldn't touch. */
export const aboutTheHolder = ({ session, name }: Cursor) => ({ "card.holder.session_id": session, "card.holder.name": name });

/** Where to draw each card that's in someone else's hand. */
export function inOthersHands(table: Table, cursors: readonly Cursor[]): ReadonlyMap<string, Point> {
  return new Map(cursors.flatMap(({ at, holding }) => (holding && heldCard(table, holding) ? [[holding.card, centre(at, holding.grab)] as const] : [])));
}

/** The zone that lights up under a dragged card: the one it will be in, if that zone is for it. The Stack never does: nothing can be put there. */
export function litZone(table: Table, card: Card, pointer: Point): Zone | null {
  const zone = zoneAt(table, pointer);
  if (zone?.kind === "library") return whatADropMeans(table, [{ card, to: pointer }], pointer)[0].kind === "return card" ? zone : null;
  if (zone?.kind === "command") return card.isCommander && card.owner === zone.seatId ? zone : null;
  return zone;
}
