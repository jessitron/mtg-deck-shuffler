/** The players at every table, and what they measure. There's one for each tabletop. */
export interface LoadDriver {
  /** How often a browser says where a dragged card is. */
  readonly stepsPerSecond: number;
  /** They dial. Each drags the card with the same index. */
  sitDown(slug: string, seats: readonly Seated[]): LoadPlayer[];
  /** Every step and drop so far has reached everyone. */
  isSettled(): boolean;
  /** Drops the server has accepted, each of which it tells the Spine. */
  dropsAccepted(): number;
  /** What happened since the last call. */
  takeMeasures(): Measures;
}

export interface Seated {
  readonly seatId: string;
  /** The instance id of the card this player drags. */
  readonly card: string;
}

export interface LoadPlayer {
  isOnline(): boolean;
  /** This player's tab has the card. */
  shows(instanceId: string): boolean;
  /** One step of a drag. The first picks the card up. */
  step(): void;
  /** Let go of the card, if it's in hand. */
  letGo(): void;
  /** The connection drops, and the tab dials again within two seconds. Milliseconds from that dial until it's online. */
  dropAndRedial(): Promise<number>;
  leave(): void;
}

export interface Measures {
  readonly counts: { readonly moves: number } & Readonly<Record<string, number>>;
  /** Milliseconds. */
  readonly latencies: Readonly<Record<string, readonly number[]>>;
}
