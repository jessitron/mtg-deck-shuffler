import { useEffect, useRef, useState } from "react";
import { heldCard, type Cursor, type Holding } from "../../shared/sharedTabletop/protocol";
import type { Card, Point, Table } from "../../shared/sharedTabletop/table";
import { inSpan } from "../observability";
import { aboutTheHolder } from "./hold";
import type { MenuItem } from "./menuItems";
import type { SharedTabletopClient } from "./tableClient";
import type { View } from "./view";

/** A menu belongs to its card for as long as a hold would: until the card moves or leaves. */
interface Open extends Omit<Holding, "grab"> {
  /** On screen. */
  readonly pointer: Point;
  readonly view: View;
}

export interface OpenMenu {
  /** As it is now: others can change it while the menu is open. */
  readonly card: Card;
  readonly pointer: Point;
  readonly view: View;
}

/** The menu of one card, for a player who may act. It closes when its card moves, leaves, or is in another's hand, and when the view moves. */
export function useCardMenu(client: SharedTabletopClient | undefined, table: Table | undefined, view: View, mayAct: boolean) {
  const [open, setOpen] = useState<Open>();
  /** What the handlers read: several events can come before React draws again. */
  const now = useRef<Open>(undefined);

  function change(next: Open | undefined) {
    now.current = next;
    setOpen(next);
  }

  const card = open && mayAct && table && open.view === view && !client?.heldBy(open.card) ? heldCard(table, open) : undefined;
  const over = open !== undefined && !card;
  useEffect(() => {
    if (over) change(undefined);
  }, [over]);

  return {
    shown: card && ({ card, pointer: open!.pointer, view } satisfies OpenMenu),
    isOpen: () => now.current !== undefined,
    open: ({ instanceId, arrival, at }: Card, pointer: Point) => change({ card: instanceId, arrival, from: at, pointer, view }),
    /** The player asked for the menu of a card that another player holds: there's none. */
    refuse({ instanceId, zone }: Card, holder: Cursor) {
      void inSpan("choose from card menu", () => {}, { "card.instance_ids": [instanceId], "card.zone": zone?.kind ?? "bare table", "menu.outcome": "in another hand", ...aboutTheHolder(holder) });
    },
    close: () => change(undefined),
    /** The player chose this from the menu, with the card as it was when they pressed. */
    choose({ id, label, action }: MenuItem, seen: Card) {
      change(undefined);
      if (!client) return;
      void inSpan("choose from card menu", (span) => span.setAttribute("menu.outcome", client.choose(seen, action)), {
        "card.instance_ids": [seen.instanceId],
        "card.zone": seen.zone?.kind ?? "bare table",
        "menu.item": id,
        "menu.choice": label.toLowerCase(),
      });
    },
  };
}

export type CardMenuControl = ReturnType<typeof useCardMenu>;
