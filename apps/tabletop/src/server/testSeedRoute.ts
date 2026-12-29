import { Request, Response } from "express";
import { slugifyTableName } from "../shared/slugify.js";
import { applyCardArrival, applyCardDiscard } from "./cardArrival.js";
import { applyCardRemoval } from "./cardRemoval.js";
import { sharedTabletopHears } from "./sharedTabletop/sharedTabletops.js";
import { MAX_SEATS } from "./cardLayout.js";

/** Express route pattern for the test-only seed seam — register this, don't hand-type it. */
export const TEST_CARD_SEED_ROUTE = "/test/tables/:tableName/cards";

/** Builds the concrete URL a test/spec posts a card.played envelope to. */
export function testCardSeedUrl(tableSlug: string): string {
  return `/test/tables/${tableSlug}/cards`;
}

/**
 * Test-only seam: verification specs and cardArrival.test.ts drive a server spawned as
 * its own process, so they need HTTP to seed a card onto a table without a live Spine.
 * Only mounted when ENABLE_TEST_SEED_ROUTE=true (set by verify.sh and cardArrival.test.ts) —
 * never in production, where card.played/card.discarded only arrive via the Spine SSE
 * subscription. Dispatches by the posted envelope's `name`, same as spineEventDispatch.ts,
 * so this seam can seed either a played or a discarded card.
 */
export async function handleTestCardSeed(req: Request, res: Response): Promise<void> {
  const tableName = slugifyTableName(req.params.tableName ?? "");
  if (!tableName) {
    res.status(400).json({ error: "table name required" });
    return;
  }

  sharedTabletopHears(tableName, req.body);
  const isDiscard = typeof req.body === "object" && req.body !== null && (req.body as { name?: unknown }).name === "card.discarded";
  const outcome = isDiscard ? await applyCardDiscard(tableName, req.body) : await applyCardArrival(tableName, req.body);
  switch (outcome.status) {
    case "invalid":
      res.status(400).json({ error: outcome.error });
      return;
    case "placed":
      res.status(201).json({ ok: true });
      return;
    case "deduped":
      res.status(200).json({ ok: true, deduped: true });
      return;
    case "rejected":
      res
        .status(409)
        .json({ error: outcome.reason === "table-full" ? `table is full: ${MAX_SEATS} seats` : "seat has not joined the table" });
      return;
  }
}

/** Express route pattern for the test-only removal seed seam — register this, don't hand-type it. */
export const TEST_CARD_REMOVAL_ROUTE = "/test/tables/:tableName/cards/remove";

/** Builds the concrete URL a test/spec posts a card.returned envelope to. */
export function testCardRemovalUrl(tableSlug: string): string {
  return `/test/tables/${tableSlug}/cards/remove`;
}

/**
 * Test-only seam mirroring `handleTestCardSeed`, but for the removal path (ticket 07):
 * drives `applyCardRemoval` directly, standing in for a card.returned arriving over the
 * Spine SSE subscription. Only mounted when ENABLE_TEST_SEED_ROUTE=true.
 */
export async function handleTestCardRemoval(req: Request, res: Response): Promise<void> {
  const tableName = slugifyTableName(req.params.tableName ?? "");
  if (!tableName) {
    res.status(400).json({ error: "table name required" });
    return;
  }

  sharedTabletopHears(tableName, req.body);
  const outcome = await applyCardRemoval(tableName, req.body);
  switch (outcome.status) {
    case "invalid":
      res.status(400).json({ error: outcome.error });
      return;
    case "removed":
      res.status(200).json({ ok: true, removed: true });
      return;
    case "not-found":
      res.status(200).json({ ok: true, removed: false });
      return;
    case "deduped":
      res.status(200).json({ ok: true, deduped: true });
      return;
    case "ignored":
      res.status(200).json({ ok: true, ignored: outcome.reason });
      return;
  }
}
