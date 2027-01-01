import { useEffect, useRef, useState, type PointerEvent } from "react";
import { heldCard, type Pointing } from "../../shared/sharedTabletop/protocol";
import { whatAClickMeans, type Card, type Point, type Table } from "../../shared/sharedTabletop/table";
import { inSpan } from "../observability";
import { moveHold, takeHold, whereItIs, type Hold } from "./hold";
import type { SharedTabletopClient } from "./tableClient";
import { toTable, type View } from "./view";

/** Marks a card's element with its instance id. */
export const CARD_ATTRIBUTE = "data-card";

const POINT_EVERY_MS = 50;

export interface Dragged {
  readonly card: Card;
  readonly pointer: Point;
  readonly to: Point;
}

/** A seated player drags a card, and letting go drops it; a press that isn't a drag clicks it. Everyone's pointer shows to the others, with the card it holds. `inOthersHands` says where those cards are drawn. */
export function useDrag(client: SharedTabletopClient | undefined, table: Table | undefined, inOthersHands: ReadonlyMap<string, Point>, view: View, mayDrag: boolean) {
  const [hold, setHold] = useState<Hold>();
  /** What the handlers read: several events can come before React draws again. */
  const now = useRef<Hold>(undefined);
  const pressedAtMs = useRef(0);
  const pointing = useRef<Pointing>(undefined);
  const saying = useRef<ReturnType<typeof setTimeout>>(undefined);

  function change(next: Hold | undefined) {
    now.current = next;
    setHold(next);
  }

  function sayNothingMore() {
    clearTimeout(saying.current);
    saying.current = undefined;
  }

  function sayWhere() {
    sayNothingMore();
    if (pointing.current) client?.pointAt(pointing.current.at, pointing.current.holding);
  }

  function point(at: Point, held: Hold | undefined) {
    pointing.current = { at, holding: held?.dragging ? { card: held.card, arrival: held.arrival, from: held.from, grab: held.grab } : undefined };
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
    };
  }, [client]);

  const card = hold && table && heldCard(table, hold);
  const gone = hold !== undefined && !card;
  useEffect(() => {
    if (gone) letGo();
  }, [gone]);

  // The table moved under the pointer.
  useEffect(() => {
    if (now.current?.dragging) point(whereItIs(now.current, view).pointer, now.current);
  }, [view]);

  function click(client: SharedTabletopClient, pressed: Card) {
    const action = whatAClickMeans(pressed);
    const meaning = action.kind === "tap card" ? (action.tapped ? "tap" : "untap") : action.kind;
    void inSpan("click card", (span) => span.setAttribute("click.outcome", client.click(pressed)), { "card.instance_ids": [pressed.instanceId], "card.zone": pressed.zone?.kind ?? "bare table", "click.meaning": meaning });
  }

  const screen = (e: PointerEvent): Point => ({ x: e.clientX, y: e.clientY });
  const isMine = (e: PointerEvent) => now.current?.pointerId === e.pointerId;
  const abandon = (e: PointerEvent) => {
    if (isMine(e)) letGo();
  };

  const handlers = {
    onPointerDown(e: PointerEvent<HTMLElement>) {
      if (!mayDrag || now.current || e.button !== 0) return;
      const id = (e.target as Element).closest(`[${CARD_ATTRIBUTE}]`)?.getAttribute(CARD_ATTRIBUTE);
      const pressed = id && table?.cards.get(id);
      if (!pressed) return;
      pressedAtMs.current = performance.now();
      // The shared tabletop captures, not the card: a card's element can go while it's held.
      e.currentTarget.setPointerCapture(e.pointerId);
      change(takeHold(pressed, inOthersHands.get(pressed.instanceId) ?? pressed.at, view, screen(e), { pointerId: e.pointerId, touch: e.pointerType === "touch" }));
    },
    onPointerMove(e: PointerEvent) {
      if (now.current && !isMine(e)) return;
      if (now.current) change(moveHold(now.current, screen(e)));
      point(toTable(view, screen(e)), now.current);
    },
    onPointerUp(e: PointerEvent) {
      if (!isMine(e)) return;
      const dropped = moveHold(now.current!, screen(e));
      change(undefined);
      if (!client) return;
      if (!dropped.dragging) return click(client, dropped.pressed);
      const { pointer, to } = whereItIs(dropped, view);
      sayNothingMore();
      void inSpan(
        "drop cards",
        (span) => span.setAttribute("drop.outcome", client.drop([{ card: dropped.card, arrival: dropped.arrival, to }], pointer)),
        { "card.count": 1, "card.instance_ids": [dropped.card], "drop.pointer.x": pointer.x, "drop.pointer.y": pointer.y, "drop.held_ms": Math.round(performance.now() - pressedAtMs.current) }
      );
    },
    onPointerCancel: abandon,
    onLostPointerCapture: abandon,
  };

  const dragged: Dragged | undefined = hold?.dragging && card ? { card, ...whereItIs(hold, view) } : undefined;
  return { dragged, handlers };
}
