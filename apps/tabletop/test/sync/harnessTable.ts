import type { SimulatedNetwork } from "./network";
import type { SyncInvariants } from "./syncInvariants";
import type { TableFaces } from "./tableFaces";

/** O2, as the harness reads it: a dumb model of the table that follows what the server accepts. */
export interface TableModel {
  /** Compares the server to the model; any difference is a violation. */
  checkTable(when: string): void;
  violations(): string[];
  /** Totals for the run's stats, by group. */
  stats(): Record<string, Record<string, number>>;
}

/**
 * A table under simulation, whatever keeps it in sync: what generated play and the oracles need
 * of it. Each adapter brings one. tldraw's is `SimulatedTable`; the shared tabletop's, `sharedTabletop/simulatedSharedTabletop.ts`.
 */
export interface HarnessTable {
  readonly seed: number;
  readonly faces: TableFaces;
  readonly network: SimulatedNetwork;
  readonly model: TableModel;
  /** O5, presence and no flicker, watching every tab. */
  readonly invariants: SyncInvariants;
  /** Adds a line to the readable trace of the run. */
  note(line: string): void;
  notes(): string[];
  /** Counts something that happened, for the run's stats. */
  count(what: string): void;
  counts(): Record<string, number>;
  /** What this player's client is, for the run's stats. */
  clientKind(name: string): string;
  goAway(name: string, closeLateBy: number): void;
  comeBack(name: string, newSession: boolean): void;
  reload(name: string): void;
  advance(ms: number): void;
  /** Delivers everything deliverable and runs timers until nothing is in flight. False if it never settles. */
  quiesce(): boolean;
  /** O1: every client that's connected shows the server's table. Returns what differs. */
  divergence(): string[];
  /** Players whose tab has crashed; they reload. O1 doesn't hold them to the server. */
  crashed(): string[];
  /** Clients the server refused for good, with the reason their client was given. */
  rejected(): string[];
  /** Clients that should be connected but aren't. */
  stranded(): string[];
  /** Errors and warnings logged while running. */
  logged(): string[];
  end(): void;
}
