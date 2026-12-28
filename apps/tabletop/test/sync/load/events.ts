import { randomUUID } from "node:crypto";

const SEAT = "load-seat";
const envelope = (tableId: string, name: string, significance: string, origin: string, payload: object) => ({
  id: randomUUID(),
  tableId,
  name,
  occurredAt: new Date().toISOString(),
  initiator: { seatId: SEAT, playerName: "Load" },
  occurredIn: "shuffler",
  origin,
  significance,
  schemaVersion: 2,
  payload,
});

export const seatJoinedEvent = (tableId: string) => envelope(tableId, "seat.joined", "administrative", "shuffler.shuffleUp", { deckName: "Load" });

export const cardPlayedEvent = (tableId: string, instanceId: string) =>
  envelope(tableId, "card.played", "domain", "shuffler.playCardSubmit", {
    face: "front",
    frontImageUrl: "https://example.test/front.jpg",
    backImageUrl: null,
    owner: SEAT,
    isCommander: false,
    cardName: "Load",
    card: { cardDefinitionId: randomUUID(), instanceId },
  });
