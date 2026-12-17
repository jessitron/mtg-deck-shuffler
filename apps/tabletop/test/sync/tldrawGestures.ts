import fc from "fast-check";
import type { TLShapeId, VecLike } from "tldraw";
import { cardShapeId } from "../../src/shared/mtgCardShape";
import { card, EDITOR_PLAYER, path, tablePoint } from "./domainCommands";
import type { EditorClient } from "./editorClient";
import { adjustLife, dragAlong, letGo, pickUp, redo, selectArea, selectAround, tapFromTheMenu, transform, turnOver, undo } from "./playerActions";
import type { SimulatedTable } from "./simulatedTable";
import { FRAME_MS } from "./simulatedTime";
import { describeCard, SEATED, Step, type Name, type TableCommand, type TableSketch } from "./tableCommands";
import { lifeCounterId } from "./tableSetting";

/**
 * What a player does at tldraw's Editor that the player face has no action for: a drag held open
 * across other commands, a selection, undo and redo, and the verbs that haven't joined the faces
 * (turn over, transform, life). They reach tldraw's edges, and they leave with tldraw.
 */

/** An Editor gesture. It does nothing, and says so, until that tab's table has loaded. */
abstract class EditorGesture extends Step {
  constructor(readonly name: Name) { super(); }
  /** Most gestures need the pointer up. */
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

const shapeOf = (card: string) => cardShapeId(card) as TLShapeId;

/** Pointer down on a card's centre, whatever lies on top there: the drag stays open across the commands that follow. */
class PickUp extends EditorGesture {
  constructor(name: Name, readonly card: string) { super(name); }
  perform(c: EditorClient, _t: SimulatedTable, m: TableSketch) {
    if (!pickUp(c, shapeOf(this.card))) return false;
    m.holding.add(this.name);
    return true;
  }
  toString() { return `${this.name} picks up ${describeCard(this.card)}`; }
}

class DragAlong extends EditorGesture {
  constructor(name: Name, readonly path: VecLike[]) { super(name); }
  check(m: Readonly<TableSketch>) { return m.holding.has(this.name); }
  perform(c: EditorClient, t: SimulatedTable) { return dragAlong(c, this.path, nextFrame(t)); }
  toString() { return `${this.name} drags along ${this.path.length} points`; }
}

class LetGo extends EditorGesture {
  check(m: Readonly<TableSketch>) { return m.holding.has(this.name); }
  perform(c: EditorClient, _t: SimulatedTable, m: TableSketch) {
    m.holding.delete(this.name);
    return letGo(c);
  }
  toString() { return `${this.name} lets go`; }
}

/** A selection box around the cards, then a drag of the first: tldraw moves every selected shape. */
class DragTogether extends EditorGesture {
  constructor(name: Name, readonly cards: string[], readonly path: VecLike[]) { super(name); }
  perform(c: EditorClient, t: SimulatedTable) {
    const ids = this.cards.map(shapeOf);
    if (!selectAround(c, ids) || !pickUp(c, ids[0])) return false;
    dragAlong(c, this.path, nextFrame(t));
    return letGo(c);
  }
  toString() { return `${this.name} selects ${this.cards.map(describeCard).join(" and ")}, and drags them along ${this.path.length} points`; }
}

class SelectArea extends EditorGesture {
  constructor(name: Name, readonly from: VecLike, readonly to: VecLike) { super(name); }
  perform(c: EditorClient) { return selectArea(c, this.from, this.to); }
  toString() { return `${this.name} drags a selection box from ${this.from.x},${this.from.y} to ${this.to.x},${this.to.y}`; }
}

class TapFromTheMenu extends EditorGesture {
  constructor(name: Name, readonly card: string) { super(name); }
  perform(c: EditorClient) { return tapFromTheMenu(c, shapeOf(this.card)); }
  toString() { return `${this.name} taps ${describeCard(this.card)} and whatever else is selected, from the card menu`; }
}

class TurnOver extends EditorGesture {
  constructor(name: Name, readonly card: string) { super(name); }
  perform(c: EditorClient) { return turnOver(c, shapeOf(this.card)); }
  toString() { return `${this.name} turns ${describeCard(this.card)} over`; }
}

class Transform extends EditorGesture {
  constructor(name: Name, readonly card: string) { super(name); }
  perform(c: EditorClient) { return transform(c, shapeOf(this.card)); }
  toString() { return `${this.name} transforms ${describeCard(this.card)}`; }
}

class AdjustLife extends EditorGesture {
  constructor(name: Name, readonly seat: number, readonly delta: number) { super(name); }
  perform(c: EditorClient) { return adjustLife(c, lifeCounterId(this.seat) as TLShapeId, this.delta); }
  toString() { return `${this.name} ${this.delta > 0 ? "adds" : "takes"} ${Math.abs(this.delta)} life ${this.delta > 0 ? "to" : "from"} ${SEATED[this.seat]}`; }
}

class Undo extends EditorGesture {
  perform(c: EditorClient) { return undo(c); }
  toString() { return `${this.name} undoes`; }
}

class Redo extends EditorGesture {
  perform(c: EditorClient) { return redo(c); }
  toString() { return `${this.name} redoes`; }
}

const editorName = fc.constant<Name>(EDITOR_PLAYER);
const seat = fc.integer({ min: 0, max: SEATED.length - 1 });
const twoOrThreeCards = fc.uniqueArray(card, { minLength: 2, maxLength: 3 });

export const tldrawGestures: fc.Arbitrary<TableCommand>[] = [
  fc.tuple(editorName, card).map(([n, c]) => new PickUp(n, c)),
  fc.tuple(editorName, path).map(([n, p]) => new DragAlong(n, p)),
  fc.tuple(editorName, path).map(([n, p]) => new DragAlong(n, p)),
  editorName.map((n) => new LetGo(n)),
  fc.tuple(editorName, twoOrThreeCards, path).map(([n, c, p]) => new DragTogether(n, c, p)),
  fc.tuple(editorName, tablePoint, tablePoint).map(([n, a, b]) => new SelectArea(n, a, b)),
  fc.tuple(editorName, card).map(([n, c]) => new TapFromTheMenu(n, c)),
  fc.tuple(editorName, card).map(([n, c]) => new TurnOver(n, c)),
  fc.tuple(editorName, card).map(([n, c]) => new Transform(n, c)),
  fc.tuple(editorName, seat, fc.integer({ min: -5, max: 5 })).map(([n, s, d]) => new AdjustLife(n, s, d)),
  editorName.map((n) => new Undo(n)),
  editorName.map((n) => new Undo(n)),
  editorName.map((n) => new Redo(n)),
];
