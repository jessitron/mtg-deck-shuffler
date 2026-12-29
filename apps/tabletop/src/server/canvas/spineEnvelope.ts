import { changesZone, landed, zoneOf, type Card, type PlayerAction, type Table, type Zone } from "../../shared/canvas/table.js";
import type { Envelope } from "../contractValidation.js";

/** Marks what this canvas sent, so it knows its own events when the Spine broadcasts them. */
export const CANVAS_ORIGIN = "tabletop.canvas";

export interface SeatedPlayer {
  readonly seatId: string;
  readonly playerName: string;
}

const zoneInWords = (zone: Zone | null) => zone && { kind: zone.kind, ...(zone.seatId !== null ? { seat: zone.seatId } : {}) };
const spot = (table: Table, card: Card) => ({ x: card.at.x, y: card.at.y, zone: zoneInWords(zoneOf(table, card)) });

const cardIdentity = (card: Card) => ({
  cardDefinitionId: card.cardDefinitionId,
  ...(card.cardSource !== "scryfall" ? { cardSource: card.cardSource } : {}),
  instanceId: card.instanceId,
});

const indexOf = (card: Card) => (card.gameCardIndex !== null ? { gameCardIndex: card.gameCardIndex } : {});

/** A player's action in the fleet's published language, `contracts/payloads/`. `table` is the table before it, and `card` is on it. */
export function spineEnvelope(action: PlayerAction, card: Card, table: Table, player: SeatedPlayer, tableId: string, id: string): Envelope<object> {
  const envelope = {
    id,
    tableId,
    occurredAt: new Date().toISOString(),
    initiator: { seatId: player.seatId, playerName: player.playerName },
    occurredIn: "tabletop",
    origin: CANVAS_ORIGIN,
  };
  const from = zoneOf(table, card);
  switch (action.kind) {
    case "move card": {
      const after = landed(table, card, action.to);
      return {
        ...envelope,
        name: "card.moved",
        schemaVersion: 1,
        significance: changesZone(from, zoneOf(table, after)) ? "domain" : "physical",
        payload: { card: cardIdentity(card), owner: card.owner, ...indexOf(card), from: spot(table, card), to: spot(table, after) },
      };
    }
    case "return card":
      return {
        ...envelope,
        name: "card.returned",
        schemaVersion: 2,
        significance: "domain",
        payload: { card: cardIdentity(card), ...indexOf(card), seat: card.owner, ...(from ? { fromZone: from.kind } : {}) },
      };
  }
}
