import { heldCard, type Holding, type ServerMessage } from "../../../src/shared/sharedTabletop/protocol";
import type { SharedTabletopClient } from "../../../src/client/sharedTabletop/tableClient";
import { inOthersHands } from "../../../src/client/sharedTabletop/hold";
import type { Point } from "../../../src/shared/sharedTabletop/table";

export const holds = (player: string, card: string, { x, y }: Point) => `${player} holds ${card} at ${x},${y}`;

/** Cards in others' hands, as a tab draws them. */
export function handsShown(client: SharedTabletopClient): string[] {
  const table = client.table();
  if (!table) return [];
  return client.cursors().flatMap((cursor) => [...inOthersHands(table, [cursor])].map(([card, at]) => holds(cursor.name, card, at)));
}

const gripOf = ({ x, y }: Point) => `${x},${y}`;

/**
 * No flicker, for a card in someone's hand: once a tab has shown the hold, it shows the card in
 * that hand until it hears of the drop. Let go too soon, and the card jumps back to its old spot and
 * then to the new one. Each hold has a grip (its grab) of its own, which is how this tells them
 * apart. Another's move of the card ends the hold, and so does a disconnect; a tap doesn't.
 */
export function startHandsOracle(describeTime: () => string) {
  const drops = new Map<string, string>();
  /** The holds each tab has shown, by grip, with the card. */
  const shown = new Map<string, Map<string, string>>();
  const found: string[] = [];

  return {
    /** The player let go of a card with this grip, and their tab made it its nth action. */
    dropped: (client: string, n: number, grab: Point) => void drops.set(`${client}#${n}`, gripOf(grab)),
    /** The player's tab has just dealt with this frame. */
    heard(player: string, tab: SharedTabletopClient, text: string) {
      const message = JSON.parse(text) as ServerMessage;
      const held = tab.cursors().flatMap(({ holding }) => holding ?? []);
      const stillIn = (hold: Holding) => heldCard(tab.table()!, hold) !== undefined;
      const before = new Map(message.type === "welcome" || message.type === "gone" ? [] : shown.get(player));
      if (message.type === "happened" && "card" in message.action && message.action.kind !== "tap card" && message.action.kind !== "bring card to front") {
        const { action, by } = message;
        const grip = by && drops.get(`${by.client}#${by.n}`);
        if (grip !== undefined && before.has(grip) && !held.some((h) => gripOf(h.grab) === grip)) found.push(`${describeTime()} flicker: ${player}'s tab put a held card back on the table before it heard of its drop`);
        for (const [g, card] of before) if (card === action.card) before.delete(g);
      } else for (const hold of held.filter(stillIn)) before.set(gripOf(hold.grab), hold.card);
      shown.set(player, before);
    },
    violations: () => [...found],
  };
}
