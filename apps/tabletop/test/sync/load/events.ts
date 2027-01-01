import { randomUUID } from "node:crypto";

const envelope = (tableId: string, name: string, significance: string, origin: string, seatId: string, payload: object) => ({
  id: randomUUID(),
  tableId,
  name,
  occurredAt: new Date().toISOString(),
  initiator: { seatId, playerName: "Load" },
  occurredIn: "shuffler",
  origin,
  significance,
  schemaVersion: 2,
  payload,
});

export const seatJoinedEvent = (tableId: string, seatId: string) => envelope(tableId, "seat.joined", "administrative", "shuffler.shuffleUp", seatId, { deckName: "Load" });

export const cardPlayedEvent = (tableId: string, seatId: string, instanceId: string) =>
  envelope(tableId, "card.played", "domain", "shuffler.playCardSubmit", seatId, {
    face: "front",
    frontImageUrl: "https://example.test/front.jpg",
    backImageUrl: null,
    owner: seatId,
    isCommander: false,
    cardName: "Load",
    card: { cardDefinitionId: randomUUID(), instanceId },
  });
