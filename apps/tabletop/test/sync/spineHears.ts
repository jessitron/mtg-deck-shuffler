/**
 * The Spine hears every action, at least once, naming its player (objective 6). And what it
 * hears is so: a card it heard go back is off the table.
 *
 * It reads the table and what the Spine heard, in the table's words; the adapter turns the
 * Spine's events into those. An action counts once the table has accepted it: a card is gone
 * from the server's table. A card can come back from its library and go again, so a return is
 * of one arrival of a card.
 */
export interface CardReturn {
  player: string;
  card: string;
  /** 1 for the first time the card came to the table. */
  arrival: number;
}

export interface SpineHears {
  /** Reads the server's table: call it whenever that may have changed. */
  observe(cards: Iterable<string>): void;
  /** A player lets go of a card over its owner's library. */
  playerReturns(player: string, card: string): void;
  /** The server is about to take the card away on the Spine's word, so the Spine knows. */
  serverReturns(card: string): void;
  arrivalOf(card: string): number;
  /**
   * `swallowed`: returns a tab finished, deleting the card. That delete can take a later arrival of
   * the card, by finishing late or by being sent again on a reconnect: pinned paths, not misses.
   * So only a card no tab has swallowed before is held to this in full.
   */
  check(heard: CardReturn[], swallowed?: CardReturn[]): SpineReport;
}

export interface SpineReport {
  /** Accepted, and the Spine never heard. */
  missed: string[];
  /** Heard, naming someone who didn't do it. */
  misnamed: string[];
  /** Heard, and the card is still on the table. */
  untrue: string[];
  /** Missed, along a path a test already pins. */
  pinned: string[];
}

export function startSpineHears(): SpineHears {
  const arrivals = new Map<string, number>();
  const lastReturnedBy = new Map<string, string>();
  const takenByServer = new Set<string>();
  const accepted: CardReturn[] = [];
  let onTable = new Set<string>();

  const arrivalOf = (card: string) => arrivals.get(card) ?? 0;
  const describe = (r: CardReturn) => `${r.card} (arrival ${r.arrival})`;

  return {
    observe(cards) {
      const now = new Set(cards);
      for (const card of now) if (!onTable.has(card)) arrivals.set(card, arrivalOf(card) + 1);
      for (const card of onTable) {
        if (now.has(card) || takenByServer.delete(card)) continue;
        accepted.push({ player: lastReturnedBy.get(card) ?? "nobody", card, arrival: arrivalOf(card) });
      }
      onTable = now;
    },
    playerReturns(player, card) {
      lastReturnedBy.set(card, player);
    },
    serverReturns(card) {
      if (onTable.has(card)) takenByServer.add(card);
    },
    arrivalOf,
    check(heard, swallowed = []) {
      const swallowedBefore = (a: CardReturn) => swallowed.some((r) => r.card === a.card && r.arrival < a.arrival);
      const pinned: string[] = [];
      const missed: string[] = [];
      const misnamed: string[] = [];
      for (const a of accepted) {
        const about = heard.filter((h) => h.card === a.card && h.arrival === a.arrival);
        if (about.length === 0) (swallowedBefore(a) ? pinned : missed).push(`${a.player} returned ${describe(a)}, and the Spine never heard`);
        else if (!about.some((h) => h.player === a.player)) misnamed.push(`${a.player} returned ${describe(a)}, and the Spine heard ${[...new Set(about.map((h) => h.player))].join(" and ")} did`);
      }
      const untrue = new Set(heard.filter((h) => onTable.has(h.card) && arrivalOf(h.card) === h.arrival).map((h) => `the Spine heard ${describe(h)} go back, and it's still on the table`));
      return { missed, misnamed, untrue: [...untrue], pinned };
    },
  };
}
