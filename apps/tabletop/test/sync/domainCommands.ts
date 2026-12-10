import fc from "fast-check";
import type { TLShapeId, VecLike } from "tldraw";
import type { EditorClient } from "./editorClient";
import { adjustLife, clickCard, dragAlong, dragTo, letGo, pickUp, redo, selectArea, selectAround, tapFromTheMenu, transform, turnOver, undo } from "./playerActions";
import type { SimulatedTable } from "./simulatedTable";
import { FRAME_MS } from "./simulatedTime";
import { commanderGhostShapeId } from "../../src/shared/mtgCardShape";
import { cardPlayed, commanderId, commanderInstanceId, lifeCounterId, playedCardId, seatTheCommanders, setTheTable, zoneId } from "./tableSetting";
import { PLAYERS, Step, type Name, type TableCommand, type TableSketch } from "./tableCommands";

/** Who sits where: seat 0 runs the Editor, the others are headless. */
export const EDITOR_PLAYER = "ann" satisfies Name;
export const SEATED = PLAYERS.slice(0, 2);
const CARDS_PER_SEAT = 3;
/** The cards each seat has played before the commands start. */
const ALREADY_PLAYED = 2;

interface CardRef {
  seat: number;
  n: number;
}

const cardName = ({ seat, n }: CardRef) => `${SEATED[seat]}'s card${n}`;
const cardIdOf = ({ seat, n }: CardRef) => playedCardId(seat, n);

/** A player's action through the Editor. It does nothing, and says so, until that tab's table has loaded. */
abstract class PlayerAction extends Step {
  constructor(readonly name: Name) { super(); }
  /** Most actions need the pointer up. */
  check(m: Readonly<TableSketch>) { return !m.holding.has(this.name); }
  act(m: TableSketch, t: SimulatedTable) {
    const client = t.editorClient(this.name);
    const kind = this.constructor.name;
    if (!client.isLoaded()) {
      t.count(`${kind}: not loaded`);
      return t.note("  (the table hasn't loaded)");
    }
    const crash = client.crash();
    if (crash) {
      t.count(`${kind}: Editor crashed`);
      return t.note(`  (the Editor has crashed: ${crash instanceof Error ? crash.message : String(crash)})`);
    }
    if (this.perform(client, t, m)) return t.count(kind);
    t.count(`${kind}: nothing to act on`);
    t.note("  (nothing to act on)");
  }
  abstract perform(client: EditorClient, t: SimulatedTable, m: TableSketch): boolean;
}

/** A frame between pointer moves, as a hand moves: the network delivers meanwhile. */
const nextFrame = (t: SimulatedTable) => () => t.advance(FRAME_MS);

class PlayCard extends Step {
  constructor(readonly card: CardRef) { super(); }
  async act(_m: TableSketch, t: SimulatedTable) {
    const records = t.syncTable.records();
    if (records.some((r) => r.id === cardIdOf(this.card))) return t.note("  (already on the table: deduped)");
    t.count("PlayCard");
    t.note(`  ${await t.writeOnServer([cardPlayed(records, this.card.seat, this.card.n)])}`);
  }
  toString() { return `${SEATED[this.card.seat]} plays card${this.card.n}: it lands on the Stack`; }
}

class PickUp extends PlayerAction {
  constructor(name: Name, readonly card: CardRef) { super(name); }
  perform(c: EditorClient, _t: SimulatedTable, m: TableSketch) {
    if (!pickUp(c, cardIdOf(this.card))) return false;
    m.holding.add(this.name);
    return true;
  }
  toString() { return `${this.name} picks up ${cardName(this.card)}`; }
}

class DragAlong extends PlayerAction {
  constructor(name: Name, readonly path: VecLike[]) { super(name); }
  check(m: Readonly<TableSketch>) { return m.holding.has(this.name); }
  perform(c: EditorClient, t: SimulatedTable) { return dragAlong(c, this.path, nextFrame(t)); }
  toString() { return `${this.name} drags along ${this.path.length} points to ${describeOffset(this.path)}`; }
}

class LetGo extends PlayerAction {
  check(m: Readonly<TableSketch>) { return m.holding.has(this.name); }
  perform(c: EditorClient, _t: SimulatedTable, m: TableSketch) {
    m.holding.delete(this.name);
    return letGo(c);
  }
  toString() { return `${this.name} lets go`; }
}

class DragCard extends PlayerAction {
  constructor(name: Name, readonly card: CardRef, readonly path: VecLike[]) { super(name); }
  perform(c: EditorClient, t: SimulatedTable) {
    if (!pickUp(c, cardIdOf(this.card))) return false;
    dragAlong(c, this.path, nextFrame(t));
    return letGo(c);
  }
  toString() { return `${this.name} drags ${cardName(this.card)} along ${this.path.length} points to ${describeOffset(this.path)}`; }
}

class MoveToGraveyard extends PlayerAction {
  constructor(name: Name, readonly card: CardRef) { super(name); }
  perform(c: EditorClient, t: SimulatedTable) {
    const graveyard = c.editor().getShapePageBounds(zoneId("graveyard", this.card.seat));
    return !!graveyard && dragTo(c, cardIdOf(this.card), graveyard.center, 4, nextFrame(t));
  }
  toString() { return `${this.name} drags ${cardName(this.card)} to its graveyard`; }
}

class TapCard extends PlayerAction {
  constructor(name: Name, readonly card: CardRef) { super(name); }
  perform(c: EditorClient) { return clickCard(c, cardIdOf(this.card)); }
  toString() { return `${this.name} clicks ${cardName(this.card)} (taps it)`; }
}

class TapFromTheMenu extends PlayerAction {
  constructor(name: Name, readonly card: CardRef) { super(name); }
  perform(c: EditorClient) { return tapFromTheMenu(c, cardIdOf(this.card)); }
  toString() { return `${this.name} taps ${cardName(this.card)} and whatever else is selected, from the card menu`; }
}

class TurnOver extends PlayerAction {
  constructor(name: Name, readonly card: CardRef) { super(name); }
  perform(c: EditorClient) { return turnOver(c, cardIdOf(this.card)); }
  toString() { return `${this.name} turns ${cardName(this.card)} over`; }
}

class Transform extends PlayerAction {
  constructor(name: Name, readonly card: CardRef) { super(name); }
  perform(c: EditorClient) { return transform(c, cardIdOf(this.card)); }
  toString() { return `${this.name} transforms ${cardName(this.card)}`; }
}

class AdjustLife extends PlayerAction {
  constructor(name: Name, readonly seat: number, readonly delta: number) { super(name); }
  perform(c: EditorClient) { return adjustLife(c, lifeCounterId(this.seat) as TLShapeId, this.delta); }
  toString() { return `${this.name} ${this.delta > 0 ? "adds" : "takes"} ${Math.abs(this.delta)} life ${this.delta > 0 ? "to" : "from"} ${SEATED[this.seat]}`; }
}

class SelectArea extends PlayerAction {
  constructor(name: Name, readonly from: VecLike, readonly to: VecLike) { super(name); }
  perform(c: EditorClient) { return selectArea(c, this.from, this.to); }
  toString() { return `${this.name} drags a selection box from ${this.from.x},${this.from.y} to ${this.to.x},${this.to.y}`; }
}

class Undo extends PlayerAction {
  perform(c: EditorClient) { return undo(c); }
  toString() { return `${this.name} undoes`; }
}

class Redo extends PlayerAction {
  perform(c: EditorClient) { return redo(c); }
  toString() { return `${this.name} redoes`; }
}

/** A selection box around the cards, then a drag of the first: tldraw moves every selected shape. */
class DragTogether extends PlayerAction {
  constructor(name: Name, readonly cards: CardRef[], readonly path: VecLike[]) { super(name); }
  perform(c: EditorClient, t: SimulatedTable) {
    const ids = this.cards.map(cardIdOf);
    if (!selectAround(c, ids) || !pickUp(c, ids[0])) return false;
    dragAlong(c, this.path, nextFrame(t));
    return letGo(c);
  }
  toString() { return `${this.name} selects ${this.cards.map(cardName).join(" and ")}, and drags them along ${this.path.length} points to ${describeOffset(this.path)}`; }
}

/** A commander leaves the command zone: cast onto the battlefield. */
class CastCommander extends PlayerAction {
  constructor(name: Name, readonly seat: number, readonly path: VecLike[]) { super(name); }
  perform(c: EditorClient, t: SimulatedTable) {
    if (!pickUp(c, commanderId(this.seat))) return false;
    dragAlong(c, this.path, nextFrame(t));
    return letGo(c);
  }
  toString() { return `${this.name} casts ${SEATED[this.seat]}'s commander, dragging it along ${this.path.length} points to ${describeOffset(this.path)}`; }
}

/** A commander goes home: dropped on its ghost, it snaps into the command zone. */
class CommanderGoesHome extends PlayerAction {
  constructor(name: Name, readonly seat: number) { super(name); }
  perform(c: EditorClient, t: SimulatedTable) {
    const ghost = c.editor().getShapePageBounds(commanderGhostShapeId(commanderInstanceId(this.seat)));
    return !!ghost && dragTo(c, commanderId(this.seat), ghost.center, 4, nextFrame(t));
  }
  toString() { return `${this.name} drags ${SEATED[this.seat]}'s commander back to the command zone`; }
}

/** A card goes back to its library: `cardRemoval` takes it off the table. */
class ReturnToLibrary extends Step {
  constructor(readonly card: CardRef) { super(); }
  async act(_m: TableSketch, t: SimulatedTable) {
    if (!t.syncTable.records().some((r) => r.id === cardIdOf(this.card))) return t.note("  (not on the table)");
    t.count("ReturnToLibrary");
    t.note(`  ${await t.writeOnServer([{ kind: "remove", id: cardIdOf(this.card) }])}`);
  }
  toString() { return `${cardName(this.card)} goes back to its library`; }
}

/**
 * A headless player moves a card in their own store, as their tab's drag would write it. Offline,
 * it goes to the sync client now, as `Edit` does: tldraw resurrects a removed card whose move waits
 * out a connect reply (tldrawSyncQuirks.test.ts).
 */
class NudgeCard extends Step {
  constructor(readonly name: Name, readonly card: CardRef, readonly x: number, readonly y: number) { super(); }
  act(_m: TableSketch, t: SimulatedTable) {
    const store = t.client(this.name).store;
    const r = store.get(cardIdOf(this.card) as never) as any;
    if (!r) return t.note("  (not in their store)");
    t.count("NudgeCard");
    store.put([{ ...r, x: this.x, y: this.y }]);
    if (!t.client(this.name).sync.isConnectedToRoom) store._flushHistory();
  }
  toString() { return `${this.name} moves ${cardName(this.card)} to ${this.x},${this.y}`; }
}

/** ann at an Editor, bo and cy headless, the table set for two seats, and the first cards played. */
export async function aGameInProgress(table: SimulatedTable) {
  for (const n of PLAYERS) table.join(n, n === EDITOR_PLAYER ? "editor" : "headless");
  table.quiesce();
  await table.writeOnServer(setTheTable(SEATED.length));
  await playOpeningCards(table);
  table.quiesce();
}

/**
 * `aGameInProgress`, plus a commander in each seat's command zone, and bo and cy pointing at the
 * table: with others' presence on the table, ann's tab syncs 30 times a second, as in a real game.
 */
export async function aCommanderGameInProgress(table: SimulatedTable) {
  await aGameInProgress(table);
  await table.writeOnServer(seatTheCommanders(table.syncTable.records(), SEATED.length));
  for (const n of PLAYERS) if (n !== EDITOR_PLAYER) table.movePointer(n, 0, 0);
  table.quiesce();
}

/** card.played for the first cards of every seat: the game is already under way. */
export async function playOpeningCards(table: SimulatedTable) {
  for (let n = 0; n < ALREADY_PLAYED; n++)
    for (let seat = 0; seat < SEATED.length; seat++) await table.writeOnServer([cardPlayed(table.syncTable.records(), seat, n)]);
}

function describeOffset(path: VecLike[]) {
  const sum = path.reduce((a, p) => ({ x: a.x + p.x, y: a.y + p.y }), { x: 0, y: 0 });
  return `${sum.x >= 0 ? "+" : ""}${sum.x},${sum.y >= 0 ? "+" : ""}${sum.y}`;
}

const editorName = fc.constant<Name>(EDITOR_PLAYER);
export const cardRef: fc.Arbitrary<CardRef> = fc.record({ seat: fc.integer({ min: 0, max: SEATED.length - 1 }), n: fc.integer({ min: 0, max: CARDS_PER_SEAT - 1 }) });
/** Page units per pointer move. A hand at 60 moves a second covers a few hundred a second. */
const step = fc.record({ x: fc.integer({ min: -120, max: 120 }), y: fc.integer({ min: -120, max: 120 }) });
export const path = fc.array(step, { minLength: 1, maxLength: 8 });
const tablePoint = fc.record({ x: fc.integer({ min: -1400, max: 1400 }), y: fc.integer({ min: -1500, max: 1500 }) });

/** What players do at the table, through an Editor, plus the cards the server lands. */
export const domainCommands: fc.Arbitrary<TableCommand>[] = [
  cardRef.map((c) => new PlayCard(c)),
  cardRef.map((c) => new PlayCard(c)),
  fc.tuple(editorName, cardRef).map(([n, c]) => new PickUp(n, c)),
  fc.tuple(editorName, path).map(([n, p]) => new DragAlong(n, p)),
  fc.tuple(editorName, path).map(([n, p]) => new DragAlong(n, p)),
  editorName.map((n) => new LetGo(n)),
  fc.tuple(editorName, cardRef, path).map(([n, c, p]) => new DragCard(n, c, p)),
  fc.tuple(editorName, cardRef, path).map(([n, c, p]) => new DragCard(n, c, p)),
  fc.tuple(editorName, cardRef).map(([n, c]) => new MoveToGraveyard(n, c)),
  fc.tuple(editorName, cardRef).map(([n, c]) => new TapCard(n, c)),
  fc.tuple(editorName, cardRef).map(([n, c]) => new TapFromTheMenu(n, c)),
  fc.tuple(editorName, cardRef).map(([n, c]) => new TurnOver(n, c)),
  fc.tuple(editorName, cardRef).map(([n, c]) => new Transform(n, c)),
  fc.tuple(editorName, fc.integer({ min: 0, max: SEATED.length - 1 }), fc.integer({ min: -5, max: 5 })).map(([n, s, d]) => new AdjustLife(n, s, d)),
  fc.tuple(editorName, tablePoint, tablePoint).map(([n, a, b]) => new SelectArea(n, a, b)),
  editorName.map((n) => new Undo(n)),
  editorName.map((n) => new Undo(n)),
  editorName.map((n) => new Redo(n)),
];

const headlessName = fc.constantFrom<Name>(...PLAYERS.filter((n) => n !== EDITOR_PLAYER));
const tableCoord = fc.integer({ min: -1400, max: 1400 });

/** The Tabletop's other server write, and other players moving the same cards. */
export const cardsComeAndGo: fc.Arbitrary<TableCommand>[] = [
  cardRef.map((c) => new ReturnToLibrary(c)),
  fc.tuple(headlessName, cardRef, tableCoord, tableCoord).map(([n, c, x, y]) => new NudgeCard(n, c, x, y)),
];

export const playCard = cardRef.map((c): TableCommand => new PlayCard(c));
export const pickUpCard = cardRef.map((c): TableCommand => new PickUp(EDITOR_PLAYER, c));
export const dragAlongPath = path.map((p): TableCommand => new DragAlong(EDITOR_PLAYER, p));
export const letGoOfCard = fc.constant<TableCommand>(new LetGo(EDITOR_PLAYER));

const seat = fc.integer({ min: 0, max: SEATED.length - 1 });
const twoOrThreeCards = fc.uniqueArray(cardRef, { minLength: 2, maxLength: 3, selector: (c) => `${c.seat}:${c.n}` });

/** Moves a game of Commander makes: several cards at once, and commanders in and out of the command zone. */
export const commanderMoves: fc.Arbitrary<TableCommand>[] = [
  fc.tuple(editorName, twoOrThreeCards, path).map(([n, c, p]) => new DragTogether(n, c, p)),
  fc.tuple(editorName, seat, path).map(([n, s, p]) => new CastCommander(n, s, p)),
  fc.tuple(editorName, seat).map(([n, s]) => new CommanderGoesHome(n, s)),
];
