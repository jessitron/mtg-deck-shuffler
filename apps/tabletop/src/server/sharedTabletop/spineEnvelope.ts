import { changesZone, landed, type Card, type PlayerAction, type Table, type ZoneName } from "../../shared/sharedTabletop/table.js";
import type { Envelope } from "../contractValidation.js";

/** Marks what this shared tabletop sent, so it knows its own events when the Spine broadcasts them. */
export const SHARED_TABLETOP_ORIGIN = "tabletop.shared";

export interface SeatedPlayer {
  readonly seatId: string;
  readonly playerName: string;
}

const zoneInWords = (zone: ZoneName | null) => zone && { kind: zone.kind, ...(zone.seatId !== null ? { seat: zone.seatId } : {}) };
const spot = ({ at, zone }: Card) => ({ x: at.x, y: at.y, zone: zoneInWords(zone) });

const cardIdentity = (card: Card) => ({
  cardDefinitionId: card.cardDefinitionId,
  ...(card.cardSource !== "scryfall" ? { cardSource: card.cardSource } : {}),
  instanceId: card.instanceId,
});

const indexOf = (card: Card) => (card.gameCardIndex !== null ? { gameCardIndex: card.gameCardIndex } : {});

const whereItLies = (card: Card) => ({ card: cardIdentity(card), owner: card.owner, ...indexOf(card), zone: zoneInWords(card.zone) });

/** A player's action in the fleet's published language, `contracts/payloads/`. `table` is the table before it, and `card` is on it. */
export function spineEnvelope(action: PlayerAction, card: Card, table: Table, player: SeatedPlayer, tableId: string, id: string): Envelope<object> {
  const envelope = {
    id,
    tableId,
    occurredAt: new Date().toISOString(),
    initiator: { seatId: player.seatId, playerName: player.playerName },
    occurredIn: "tabletop",
    origin: SHARED_TABLETOP_ORIGIN,
  };
  switch (action.kind) {
    case "move card": {
      const after = landed(table, card, action);
      return {
        ...envelope,
        name: "card.moved",
        schemaVersion: 1,
        significance: changesZone(card.zone, after.zone) ? "domain" : "physical",
        payload: { card: cardIdentity(card), owner: card.owner, ...indexOf(card), from: spot(card), to: spot(after) },
      };
    }
    case "tap card":
      return { ...envelope, name: action.tapped ? "card.tapped" : "card.untapped", schemaVersion: 1, significance: "domain", payload: whereItLies(card) };
    case "transform card":
      return { ...envelope, name: "card.transformed", schemaVersion: 1, significance: "domain", payload: { ...whereItLies(card), face: action.face } };
    case "turn card over":
      return action.faceDown
        ? { ...envelope, name: "card.turned-face-down", schemaVersion: 1, significance: "domain", payload: whereItLies(card) }
        : { ...envelope, name: "card.turned-face-up", schemaVersion: 1, significance: "domain", payload: { ...whereItLies(card), face: card.face } };
    case "bring card to front":
      return { ...envelope, name: "card.brought-to-front", schemaVersion: 1, significance: "physical", payload: whereItLies(card) };
    case "return card":
      return {
        ...envelope,
        name: "card.returned",
        schemaVersion: 2,
        significance: "domain",
        payload: { card: cardIdentity(card), ...indexOf(card), seat: card.owner, ...(card.zone ? { fromZone: card.zone.kind } : {}) },
      };
  }
}
