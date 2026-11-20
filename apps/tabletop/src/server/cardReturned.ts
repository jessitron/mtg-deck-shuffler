import { Request, Response } from "express";
import { trace } from "@opentelemetry/api";
import { getOrCreateRoom } from "./rooms.js";
import { slugifyTableName, tableNameFromSlug } from "../shared/slugify.js";
import { sendCardReturnedToSpineBestEffort } from "./sendCardReturned.js";
import { CARD_SOURCES, cardSpanAttributes, isCardSource } from "../shared/cardSource.js";

interface CardReturnedRequestBody {
  seatId?: string;
  cardDefinitionId?: string;
  /** Optional: tabs loaded before this field existed don't send it. Unchecked until `isCardSource`. */
  cardSource?: unknown;
  gameCardIndex?: number;
  fromZone?: string;
}

/**
 * The library-portal swallow's send leg (ticket 12): the client has already decided to
 * swallow a card and needs a 2xx before it commits the shape's deletion (send-then-commit).
 * `seatId` here is the library zone the card was dropped on (`ZoneHit.seatId`), not
 * necessarily the card's own owner — today the swallow gate only arms a library for its
 * own owner's cards, so the two coincide, but this route addresses the drop target.
 * `playerName`/the Spine's real `tableId` are resolved server-side from the room registry,
 * the same lookup `handleSeatJoined` already does.
 */
export async function handleCardReturned(req: Request, res: Response): Promise<void> {
  const tableName = slugifyTableName(req.params.tableName ?? "");
  if (!tableName) {
    res.status(400).json({ error: "table name required" });
    return;
  }

  const body = req.body as CardReturnedRequestBody;
  const { seatId, cardDefinitionId, gameCardIndex, fromZone } = body;
  if (!seatId || !cardDefinitionId || typeof gameCardIndex !== "number") {
    res.status(400).json({ error: "seatId, cardDefinitionId, and gameCardIndex are required" });
    return;
  }
  const cardSource = body.cardSource ?? "scryfall";
  if (!isCardSource(cardSource)) {
    res.status(400).json({ error: `cardSource must be one of: ${CARD_SOURCES.join(", ")}` });
    return;
  }

  const entry = getOrCreateRoom(tableName);
  if (!entry.spineTableId) {
    res.status(409).json({ error: "table has no live Spine subscription yet" });
    return;
  }
  const playerArea = entry.seats.get(seatId);
  if (!playerArea) {
    res.status(404).json({ error: "seat not found on this table" });
    return;
  }

  trace.getActiveSpan()?.setAttributes({
    "table.name": tableNameFromSlug(tableName),
    "table.slug": tableName,
    "seat.id": seatId,
    ...cardSpanAttributes({ cardDefinitionId, cardSource }),
    "card.game_card_index": gameCardIndex,
  });

  const ok = await sendCardReturnedToSpineBestEffort({
    tableId: entry.spineTableId,
    seatId,
    playerName: playerArea.playerName,
    cardDefinitionId,
    cardSource,
    gameCardIndex,
    ...(fromZone !== undefined ? { fromZone } : {}),
  });

  if (ok) {
    res.status(200).json({ ok: true });
  } else {
    res.status(502).json({ ok: false, error: "the Spine did not confirm the card.returned event" });
  }
}
