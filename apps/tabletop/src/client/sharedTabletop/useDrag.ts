import { useEffect, useRef, useState, type MouseEvent, type PointerEvent } from "react";
import { heldCard, type Cursor, type Holding, type Pointing } from "../../shared/sharedTabletop/protocol";
import { whatAClickMeans, type Card, type Point, type Table } from "../../shared/sharedTabletop/table";
import { inSpan } from "../observability";
import type { CardMenuControl } from "./useCardMenu";
import { aboutTheHolder, moveHold, takeHold, whereItIs, type Hold } from "./hold";
import type { SharedTabletopClient } from "./tableClient";
import { toTable, type View } from "./view";

/** Marks a card's element with its instance id. */
export const CARD_ATTRIBUTE = "data-card";

const POINT_EVERY_MS = 50;
const LONG_PRESS_MS = 500;

export interface Dragged {
  readonly card: Card;
  readonly pointer: Point;
  readonly to: Point;
}

/** A seated player drags a card, and letting go drops it; a press that isn't a drag clicks it. Everyone's pointer shows to the others, with the card it holds. A right-click on a card opens its menu, and so does a finger held still on it. A card in another player's hand is theirs: a press on it does nothing. Losing the connection takes the card out of this player's hand. */
export function useDrag(client: SharedTabletopClient | undefined, table: Table | undefined, view: View, mayDrag: boolean, menu: CardMenuControl) {
  const [hold, setHold] = useState<Hold>();
  /** What the handlers read: several events can come before React draws again. */
  const now = useRef<Hold>(undefined);
  const pressedAtMs = useRef(0);
  const pointing = useRef<Pointing>(undefined);
  const heldMs = () => Math.round(performance.now() - pressedAtMs.current);
  const longPress = useRef<ReturnType<typeof setTimeout>>(undefined);
  const byTouch = useRef(false);
  const saying = useRef<ReturnType<typeof setTimeout>>(undefined);

  function change(next: Hold | undefined) {
    now.current = next;
    setHold(next);
    if (!next || next.dragging) clearTimeout(longPress.current);
  }

  function sayNothingMore() {
    clearTimeout(saying.current);
    saying.current = undefined;
  }

  function sayWhere() {
    sayNothingMore();
    if (pointing.current) client?.pointAt(pointing.current.at, pointing.current.holding);
  }

  const inHand = (held: Hold | undefined): Holding | undefined => (held?.dragging ? { card: held.card, arrival: held.arrival, from: held.from, grab: held.grab } : undefined);

  function point(at: Point, held: Hold | undefined) {
    pointing.current = { at, holding: inHand(held) };
    saying.current ??= setTimeout(sayWhere, POINT_EVERY_MS);
  }

  /** Without a drop: the card goes back, and the others see that at once. */
  function letGo() {
    const wasDragging = now.current?.dragging;
    change(undefined);
    if (!wasDragging || !pointing.current) return;
    pointing.current = { at: pointing.current.at };
    sayWhere();
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && letGo();
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", letGo);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", letGo);
      sayNothingMore();
      clearTimeout(longPress.current);
    };
  }, [client]);

  const holder = hold && client?.heldBy(hold.card);
  const disconnected = hold?.dragging === true && !client?.holding();
  const card = hold && table && !holder && !disconnected ? heldCard(table, hold) : undefined;
  const gone = hold !== undefined && !card;
  useEffect(() => {
    if (!gone) return;
    if (holder && !hold.dragging) lostTheClick(hold.pressed, holder);
    if (hold.dragging && (holder || disconnected)) {
      void inSpan("drop cards", () => {}, { "card.count": 1, "card.instance_ids": [hold.card], "drop.held_ms": heldMs(), "drop.outcome": holder ? "in another hand" : "lost the connection", ...(holder ? aboutTheHolder(holder) : {}) });
    }
    letGo();
  }, [gone]);

  // The table moved under the pointer.
  useEffect(() => {
    if (now.current?.dragging) point(whereItIs(now.current, view).pointer, now.current);
  }, [view]);

  function aboutTheClick(pressed: Card) {
    const action = whatAClickMeans(pressed);
    const meaning = action.kind === "tap card" ? (action.tapped ? "tap" : "untap") : action.kind;
    return { "card.instance_ids": [pressed.instanceId], "card.zone": pressed.zone?.kind ?? "bare table", "click.meaning": meaning };
  }

  const lostTheClick = (pressed: Card, holder: Cursor) => void inSpan("click card", () => {}, { ...aboutTheClick(pressed), "click.outcome": "in another hand", ...aboutTheHolder(holder) });

  const click = (client: SharedTabletopClient, pressed: Card) => void inSpan("click card", (span) => span.setAttribute("click.outcome", client.click(pressed)), aboutTheClick(pressed));

  function cardUnder(e: MouseEvent): Card | undefined {
    const id = (e.target as Element).closest(`[${CARD_ATTRIBUTE}]`)?.getAttribute(CARD_ATTRIBUTE);
    return id ? table?.cards.get(id) : undefined;
  }

  /** The press was for the menu, so letting go is no click. */
  function openMenu(card: Card, at: Point) {
    letGo();
    menu.open(card, at);
  }

  const screen = (e: MouseEvent): Point => ({ x: e.clientX, y: e.clientY });
  const isMine = (e: PointerEvent) => now.current?.pointerId === e.pointerId;
  const abandon = (e: PointerEvent) => {
    if (isMine(e)) letGo();
  };

  const handlers = {
    onPointerDown(e: PointerEvent<HTMLElement>) {
      byTouch.current = e.pointerType === "touch";
      if (now.current) clearTimeout(longPress.current);
      if (menu.isOpen()) {
        // A press outside the menu closes it, and does nothing else.
        menu.close();
        return;
      }
      if (!mayDrag || now.current || e.button !== 0) return;
      const pressed = cardUnder(e);
      if (!pressed) return;
      const holder = client?.heldBy(pressed.instanceId);
      if (holder) return lostTheClick(pressed, holder);
      pressedAtMs.current = performance.now();
      // The shared tabletop captures, not the card: a card's element can go while it's held.
      e.currentTarget.setPointerCapture(e.pointerId);
      change(takeHold(pressed, view, screen(e), { pointerId: e.pointerId, touch: byTouch.current }));
      if (byTouch.current) longPress.current = setTimeout(() => now.current && openMenu(now.current.pressed, now.current.pointer), LONG_PRESS_MS);
    },
    onPointerMove(e: PointerEvent) {
      if (now.current && !isMine(e)) return;
      const wasDragging = now.current?.dragging;
      if (now.current) change(moveHold(now.current, screen(e)));
      point(toTable(view, screen(e)), now.current);
      // Two players can want one card: the table gives it to the first it hears from.
      if (now.current?.dragging && !wasDragging) sayWhere();
    },
    onPointerUp(e: PointerEvent) {
      if (!isMine(e)) return;
      const wasDragging = now.current!.dragging;
      const dropped = moveHold(now.current!, screen(e));
      change(undefined);
      if (!client || !mayDrag) return;
      if (!dropped.dragging) return click(client, dropped.pressed);
      const { pointer } = whereItIs(dropped, view);
      sayNothingMore();
      // A flick can be a drag only now, and the table takes a drop from a hand it has heard of.
      if (!wasDragging || client.holding()) client.pointAt(pointer, inHand(dropped));
      void inSpan(
        "drop cards",
        (span) => span.setAttribute("drop.outcome", client.drop(pointer)),
        { "card.count": 1, "card.instance_ids": [dropped.card], "drop.pointer.x": pointer.x, "drop.pointer.y": pointer.y, "drop.held_ms": heldMs() }
      );
    },
    onContextMenu(e: MouseEvent) {
      if (now.current?.dragging) return e.preventDefault();
      const card = now.current?.pressed ?? cardUnder(e);
      if (!mayDrag || !card) return;
      e.preventDefault();
      const holder = client?.heldBy(card.instanceId);
      if (holder) return menu.refuse(card, holder);
      // A finger has its own timer. Browsers differ on when, and whether, they send this for one.
      if (!byTouch.current) openMenu(card, screen(e));
    },
    onPointerCancel: abandon,
    onLostPointerCapture: abandon,
  };

  const dragged: Dragged | undefined = hold?.dragging && card ? { card, ...whereItIs(hold, view) } : undefined;
  return { dragged, handlers };
}
