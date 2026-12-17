import fc from "fast-check";
import type { SimulatedTable } from "./simulatedTable";
import type { Point } from "./tableFaces";
import { cardPlayed, commanderInstanceId, instanceId, seatTheCommanders, setTheTable } from "./tableSetting";
import { PlayerActs, PLAYERS, SEATED, ServerActs, type Name, type TableCommand } from "./tableCommands";

/** ann runs the Editor; bo and cy are headless. */
export const EDITOR_PLAYER = "ann" satisfies Name;
const CARDS_PER_SEAT = 3;
/** The cards each seat has played before the commands start. */
const ALREADY_PLAYED = 2;
const IMAGES = ["img0", "img1"];

/** ann at an Editor, bo and cy headless, the table set for two seats, and the first cards played. */
export async function aGameInProgress(table: SimulatedTable) {
  for (const n of PLAYERS) table.join(n, n === EDITOR_PLAYER ? "editor" : "headless");
  table.quiesce();
  await table.writeOnServer(setTheTable(SEATED.length));
  await playOpeningCards(table);
  table.quiesce();
}

/** `aGameInProgress`, plus a commander and its ghost in each seat's command zone. */
export async function aCommanderGame(table: SimulatedTable) {
  await aGameInProgress(table);
  await table.writeOnServer(seatTheCommanders(table.syncTable.records(), SEATED.length));
  table.quiesce();
}

/**
 * `aCommanderGame`, with bo and cy pointing at the table: with others' presence on the table,
 * ann's tab syncs 30 times a second, as in a real game.
 */
export async function aCommanderGameInProgress(table: SimulatedTable) {
  await aCommanderGame(table);
  for (const n of PLAYERS) if (n !== EDITOR_PLAYER) table.movePointer(n, 0, 0);
  table.quiesce();
}

/** card.played for the first cards of every seat: the game is already under way. */
export async function playOpeningCards(table: SimulatedTable) {
  for (let n = 0; n < ALREADY_PLAYED; n++)
    for (let seat = 0; seat < SEATED.length; seat++) await table.writeOnServer([cardPlayed(table.syncTable.records(), seat, n)]);
}

const seat = fc.integer({ min: 0, max: SEATED.length - 1 });
const nth = fc.integer({ min: 0, max: CARDS_PER_SEAT - 1 });
/** A played card, by instance id. */
export const card = fc.tuple(seat, nth).map(([s, n]) => instanceId(s, n));
const commander = seat.map(commanderInstanceId);
const anyCard = fc.oneof({ weight: 4, arbitrary: card }, { weight: 1, arbitrary: commander });
/** Page units per pointer move. A hand at 60 moves a second covers a few hundred a second. */
const step = fc.record({ x: fc.integer({ min: -120, max: 120 }), y: fc.integer({ min: -120, max: 120 }) });
export const path = fc.array(step, { minLength: 1, maxLength: 8 });
export const tablePoint: fc.Arbitrary<Point> = fc.record({ x: fc.integer({ min: -1400, max: 1400 }), y: fc.integer({ min: -1500, max: 1500 }) });
/** Zones a card can be dropped in. A library swallows the card and calls the Spine, which the harness has no fake of yet. */
const zone = fc.oneof(
  fc.constant("stack"),
  fc.tuple(fc.constantFrom("playmat", "graveyard", "command"), seat).map(([z, s]) => `${z} of seat-${s}`)
);
const image = fc.constantFrom(...IMAGES);
const player = fc.constantFrom<Name>(...PLAYERS);

const acts = <T,>(arb: fc.Arbitrary<T>, action: (n: Name, t: T) => ConstructorParameters<typeof PlayerActs>[1]) =>
  fc.tuple(player, arb).map(([n, t]): TableCommand => new PlayerActs(n, action(n, t)));

/** The player face: any player plays with cards and images, at an Editor or headless. */
export const playersAct: fc.Arbitrary<TableCommand>[] = [
  acts(fc.tuple(anyCard, path), (_, [card, path]) => ({ kind: "move card", card, path })),
  acts(fc.tuple(anyCard, path), (_, [card, path]) => ({ kind: "move card", card, path })),
  acts(fc.tuple(anyCard, zone), (_, [card, zone]) => ({ kind: "move card to zone", card, zone })),
  acts(card, (_, card) => ({ kind: "tap", card })),
  acts(card, (_, card) => ({ kind: "tap", card })),
  acts(fc.tuple(image, tablePoint), (_, [image, at]) => ({ kind: "paste image", image, at })),
  acts(fc.tuple(image, tablePoint), (_, [image, at]) => ({ kind: "paste image", image, at })),
  acts(fc.tuple(image, tablePoint), (_, [image, at]) => ({ kind: "paste image", image, at })),
  acts(fc.tuple(image, path), (_, [image, path]) => ({ kind: "move image", image, path })),
  acts(fc.tuple(image, fc.constantFrom(0.5, 0.8, 1.25, 2)), (_, [image, scale]) => ({ kind: "resize image", image, scale })),
  acts(fc.tuple(image, fc.constantFrom(-90, -30, 15, 45, 90)), (_, [image, degrees]) => ({ kind: "rotate image", image, degrees })),
  acts(image, (_, image) => ({ kind: "delete image", image })),
  acts(tablePoint, (_, at) => ({ kind: "move cursor", at })),
];

/** The server face: cards arrive as their owners play them, and go back to their libraries. */
export const serverActs: fc.Arbitrary<TableCommand>[] = [
  fc.tuple(seat, nth).map(([s, n]) => new ServerActs({ kind: "card arrives", seat: s, n })),
  fc.tuple(seat, nth).map(([s, n]) => new ServerActs({ kind: "card arrives", seat: s, n })),
  card.map((c) => new ServerActs({ kind: "card returns", card: c })),
];
