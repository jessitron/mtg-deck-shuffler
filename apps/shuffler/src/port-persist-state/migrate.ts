import { PERSISTED_GAME_STATE_VERSION } from "./types.js";

type Persisted = { version?: unknown; gameCards?: { location?: { type?: string } }[]; events?: unknown[] };
type PersistedMove = { fromLocation?: { type?: string }; toLocation?: { type?: string } };

function renameRevealedToLookAt(location: { type?: string } | undefined) {
  if (location?.type === "Revealed") location.type = "LookAt";
}

function migrateMove(move: PersistedMove | undefined) {
  renameRevealedToLookAt(move?.fromLocation);
  renameRevealedToLookAt(move?.toLocation);
}

/** Upgrades older persisted games this build can still read. Anything else passes through unchanged for the version check to reject. */
export function migratePersistedGameState<T extends Persisted>(stored: T): T {
  if (stored?.version !== 12) return stored;
  const psg = structuredClone(stored);
  for (const gameCard of psg.gameCards ?? []) renameRevealedToLookAt(gameCard.location);
  for (const event of (psg.events ?? []) as { move?: PersistedMove; moves?: PersistedMove[] }[]) {
    migrateMove(event.move);
    for (const move of event.moves ?? []) migrateMove(move);
  }
  return { ...psg, version: PERSISTED_GAME_STATE_VERSION };
}
