import type { TableState } from "./tableState";

/**
 * The harness's two faces on a table, in actions. Generators speak these; each adapter compiles
 * them to what its canvas does, and projects what it holds to a `TableState` for the oracles.
 * tldraw's adapter is `tldrawFaces.ts`.
 *
 * Names are the table's, never the adapter's: a card by its instance id ("s0c1", a commander
 * "s0cmd"), a zone by its `TableState` name ("graveyard of seat-0", "stack"), an image by the
 * name a player pastes it under ("img0").
 */

export interface Point {
  x: number;
  y: number;
}

/** What a player does at their tab. A path is a hand's movement: page offsets, one per pointer move. */
export type PlayerAction =
  | { kind: "move card"; card: string; path: Point[] }
  | { kind: "move card to zone"; card: string; zone: string }
  | { kind: "tap"; card: string }
  /** From the card's menu. */
  | { kind: "transform"; card: string }
  | { kind: "turn over"; card: string }
  | { kind: "paste image"; image: string; at: Point }
  | { kind: "move image"; image: string; path: Point[] }
  | { kind: "resize image"; image: string; scale: number }
  | { kind: "rotate image"; image: string; degrees: number }
  | { kind: "delete image"; image: string }
  | { kind: "move cursor"; at: Point };

/** What the Tabletop server does on its own: a card arrives when its owner plays it, and goes back to its library. */
export type ServerAction = { kind: "card arrives"; seat: number; n: number } | { kind: "card returns"; card: string };

/** "not loaded": the tab has no table to act on yet. "watching": a visitor with no seat can't. "crashed": the tab shows a crash screen. */
export type PlayerOutcome = "done" | "watching" | "nothing to act on" | "not loaded" | { crashed: string };
export type ServerOutcome = "landed" | "refused" | "nothing to act on";

export interface PlayerFace {
  act(player: string, action: PlayerAction): PlayerOutcome;
  /** The table as this player's tab shows it. */
  table(player: string): TableState;
}

export interface ServerFace {
  act(action: ServerAction): Promise<ServerOutcome>;
  table(): TableState;
}

export interface TableFaces {
  player: PlayerFace;
  server: ServerFace;
}
