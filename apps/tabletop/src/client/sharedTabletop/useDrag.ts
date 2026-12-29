import { useEffect, useRef, useState, type PointerEvent } from "react";
import { cardNamed, type Card, type Point, type Table } from "../../shared/sharedTabletop/table";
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

/** A seated player drags a card, and letting go drops it. Everyone's pointer shows to the others. */
export function useDrag(client: SharedTabletopClient | undefined, table: Table | undefined, view: View, mayDrag: boolean) {
  const [hold, setHold] = useState<Hold>();
  /** What the handlers read: several events can come before React draws again. */
  const now = useRef<Hold>(undefined);
  const pointingAt = useRef<Point>(undefined);
  const pointing = useRef<ReturnType<typeof setTimeout>>(undefined);

  function change(next: Hold | undefined) {
    now.current = next;
    setHold(next);
  }

  function point(at: Point) {
    pointingAt.current = at;
    pointing.current ??= setTimeout(() => {
      pointing.current = undefined;
      client?.pointAt(pointingAt.current!);
    }, POINT_EVERY_MS);
  }

  useEffect(() => {
    const letGo = () => change(undefined);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && letGo();
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", letGo);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", letGo);
      clearTimeout(pointing.current);
      pointing.current = undefined;
    };
  }, [client]);

  const card = hold && table && cardNamed(table, hold);
  const gone = hold !== undefined && !card;
  useEffect(() => {
    if (gone) change(undefined);
  }, [gone]);

  const screen = (e: PointerEvent): Point => ({ x: e.clientX, y: e.clientY });
  const isMine = (e: PointerEvent) => now.current?.pointerId === e.pointerId;
  const abandon = (e: PointerEvent) => {
    if (isMine(e)) change(undefined);
  };

  const handlers = {
    onPointerDown(e: PointerEvent<HTMLElement>) {
      if (!mayDrag || now.current || e.button !== 0) return;
      const id = (e.target as Element).closest(`[${CARD_ATTRIBUTE}]`)?.getAttribute(CARD_ATTRIBUTE);
      const pressed = id && table?.cards.get(id);
      if (!pressed) return;
      // The shared tabletop captures, not the card: a card's element can go while it's held.
      e.currentTarget.setPointerCapture(e.pointerId);
      change(takeHold(pressed, view, screen(e), { pointerId: e.pointerId, touch: e.pointerType === "touch" }));
    },
    onPointerMove(e: PointerEvent) {
      point(toTable(view, screen(e)));
      if (isMine(e)) change(moveHold(now.current!, screen(e)));
    },
    onPointerUp(e: PointerEvent) {
      if (!isMine(e)) return;
      const dropped = moveHold(now.current!, screen(e));
      change(undefined);
      if (!client || !dropped.dragging) return;
      const { pointer, to } = whereItIs(dropped, view);
      client.pointAt(pointer);
      void inSpan(
        "drop cards",
        (span) => span.setAttribute("drop.outcome", client.drop([{ card: dropped.card, arrival: dropped.arrival, to }], pointer)),
        { "card.count": 1, "card.instance_ids": [dropped.card], "drop.pointer.x": pointer.x, "drop.pointer.y": pointer.y }
      );
    },
    onPointerCancel: abandon,
    onLostPointerCapture: abandon,
  };

  const dragged: Dragged | undefined = hold?.dragging && card ? { card, ...whereItIs(hold, view) } : undefined;
  return { dragged, handlers };
}
