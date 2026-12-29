import { changesZone, zoneAt, type Card, type PlayerAction, type Point, type Table, type Zone } from "../../shared/canvas/table.js";
import type { Envelope } from "../contractValidation.js";

export interface SeatedPlayer {
  readonly seatId: string;
  readonly playerName: string;
}

const zoneInWords = (zone: Zone | null) => zone && { kind: zone.kind, ...(zone.seatId !== null ? { seat: zone.seatId } : {}) };
const spot = (table: Table, at: Point) => ({ x: at.x, y: at.y, zone: zoneInWords(zoneAt(table, at)) });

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
    origin: "tabletop.canvas",
  };
  const from = zoneAt(table, card.at);
  switch (action.kind) {
    case "move card":
      return {
        ...envelope,
        name: "card.moved",
        schemaVersion: 1,
        significance: changesZone(from, zoneAt(table, action.to)) ? "domain" : "physical",
        payload: { card: cardIdentity(card), owner: card.owner, ...indexOf(card), from: spot(table, card.at), to: spot(table, action.to) },
      };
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
