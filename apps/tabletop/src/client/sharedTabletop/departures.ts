import { cardNamed, type Card, type Table } from "../../shared/sharedTabletop/table";
import { SWIRL_MS } from "../swirl";

/** One card's swirl into its library, as this page draws it. */
export interface Departure {
  /** The card and its arrival. */
  readonly key: string;
  readonly card: Card;
  /** The page showed it on the table until now. Otherwise it's in its library at first look, turning. */
  readonly fliesIn: boolean;
  /** The Spine has heard. */
  readonly leaving: boolean;
  readonly since: number;
}

/** Keeps each swirl until it's over: the Spine often answers before the card is in. */
export interface Departures {
  /** Every table the page shows, in order. */
  see(table: Table | undefined): void;
  shown(): readonly Departure[];
  untilItIsIn(departure: Departure): number;
  /** It has left. */
  over(key: string): void;
}

const keyOf = ({ instanceId, arrival }: Card) => `${instanceId} ${arrival}`;

export function startDepartures(now: () => number = () => performance.now()): Departures {
  const departures = new Map<string, Departure>();
  let before: Table | undefined;

  return {
    see(table) {
      if (!table || table === before) return;
      for (const card of table.departing.values()) {
        const key = keyOf(card);
        if (departures.has(key)) continue;
        const fliesIn = before !== undefined && cardNamed(before, { card: card.instanceId, arrival: card.arrival }) !== undefined;
        departures.set(key, { key, card, fliesIn, leaving: false, since: now() });
      }
      for (const [key, departure] of departures) {
        const { instanceId } = departure.card;
        const departing = table.departing.get(instanceId);
        if (table.cards.has(instanceId)) departures.delete(key);
        else if (!departure.leaving && (!departing || keyOf(departing) !== key)) departures.set(key, { ...departure, leaving: true });
      }
      before = table;
    },
    shown: () => [...departures.values()],
    untilItIsIn: ({ fliesIn, since }) => (fliesIn ? Math.max(0, since + SWIRL_MS - now()) : 0),
    over: (key) => void departures.delete(key),
  };
}
