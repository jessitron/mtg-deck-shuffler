interface Move<Viewer> {
  readonly x: number;
  readonly at: number;
  readonly waiting: Set<Viewer>;
}

/**
 * Moves on their way to the other players, and how long each took to reach the last of them.
 * A card's x only grows, so a tab that shows a later x has shown them all.
 */
export class OnTheWay<Viewer> {
  private moves = new Map<string, Move<Viewer>[]>();
  private latencies: number[] = [];

  sent(card: string, x: number, viewers: readonly Viewer[]) {
    if (viewers.length === 0) return;
    const moves = this.moves.get(card) ?? [];
    this.moves.set(card, moves);
    moves.push({ x, at: performance.now(), waiting: new Set(viewers) });
  }

  shown(viewer: Viewer, card: string, x: number) {
    const moves = this.moves.get(card);
    if (!moves) return;
    for (const m of moves) if (m.x <= x) m.waiting.delete(viewer);
    while (moves.length && moves[0].waiting.size === 0) this.latencies.push(performance.now() - moves.shift()!.at);
  }

  unseen = () => [...this.moves.values()].reduce((n, moves) => n + moves.length, 0);

  /** The latencies since the last call. Whatever is still on its way is forgotten. */
  take(): number[] {
    const taken = this.latencies;
    this.latencies = [];
    this.moves.clear();
    return taken;
  }
}
