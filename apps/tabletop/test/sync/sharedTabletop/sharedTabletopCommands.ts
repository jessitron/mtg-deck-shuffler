import fc from "fast-check";
import { path, tablePoint } from "../domainCommands";
import type { HarnessTable } from "../harnessTable";
import {
  Advance,
  advanceMs,
  ComeBack,
  Delay,
  describeCard,
  describePlayerAction,
  everyoneDropsAndComesBack,
  GoAway,
  Heal,
  name,
  Partition,
  PlayerActs,
  Quiesce,
  Reload,
  SEATED,
  ServerActs,
  settleAndCheck,
  Step,
  tail,
  type Name,
  type TableCommand,
  type TableSketch,
} from "../tableCommands";
import type { Point } from "../tableFaces";
import { commanderInstanceId, instanceId } from "../tableSetting";
import type { SharedTabletopSpineMood, SimulatedSharedTabletop } from "./simulatedSharedTabletop";

class SpineIs extends Step {
  constructor(readonly mood: SharedTabletopSpineMood) { super(); }
  act(_m: TableSketch, t: HarnessTable) { (t as SimulatedSharedTabletop).spine.mood = this.mood; }
  toString() { return `the Spine: ${this.mood}`; }
}

class SpineTakes extends Step {
  constructor(readonly ms: number) { super(); }
  act(_m: TableSketch, t: HarnessTable) { (t as SimulatedSharedTabletop).spine.latencyMs = this.ms; }
  toString() { return `the Spine takes ${this.ms}ms`; }
}

/** A drag stays open across whatever else happens: the other players, the network, the Shuffler. */
abstract class WithAHeldCard extends Step {
  constructor(readonly name: Name) { super(); }
  check(m: Readonly<TableSketch>) { return m.holding.has(this.name); }
}

class PicksUp extends Step {
  constructor(readonly name: Name, readonly card: string, readonly grip: Point) { super(); }
  check(m: Readonly<TableSketch>) { return !m.holding.has(this.name) && !m.pressing?.has(this.name); }
  act(m: TableSketch, t: HarnessTable) {
    const outcome = (t as SimulatedSharedTabletop).pickUp(this.name, this.card, this.grip);
    t.count(`pick up: ${outcome}`);
    if (outcome === "done") m.holding.add(this.name);
    else t.note(`  (${outcome})`);
  }
  toString() { return `${this.name} picks up ${describeCard(this.card)}, its middle ${this.grip.x},${this.grip.y} from the pointer`; }
}

/** What changes a card where it lies. */
type Change = "tap" | "transform" | "turn over";
const change = fc.constantFrom<Change>("tap", "transform", "turn over");

/** The other player tries to change the card while it's held: before their tab has heard of the hold, or after. */
class PicksUpWhatAnotherChanges extends PicksUp {
  constructor(name: Name, card: string, grip: Point, readonly other: Name, readonly change: Change, readonly heardFirst: boolean) { super(name, card, grip); }
  override check(m: Readonly<TableSketch>) { return super.check(m) && !m.holding.has(this.other) && !m.pressing?.has(this.other); }
  override act(m: TableSketch, t: HarnessTable) {
    super.act(m, t);
    if (this.heardFirst) t.advance(50);
    t.faces.player.act(this.other, { kind: this.change, card: this.card });
  }
  override toString() { return `${super.toString()}, and in that hand ${this.other}${this.heardFirst ? "" : ", who hasn't heard,"} ${describePlayerAction({ kind: this.change, card: this.card })}`; }
}

/** The table lets the holder change the card in their own hand, and the others go on seeing it there. */
class PicksUpAndChanges extends PicksUp {
  constructor(name: Name, card: string, grip: Point, readonly change: Change) { super(name, card, grip); }
  override act(m: TableSketch, t: HarnessTable) {
    super.act(m, t);
    t.faces.player.act(this.name, { kind: this.change, card: this.card });
  }
  override toString() { return `${super.toString()}, and ${describePlayerAction({ kind: this.change, card: this.card })} in their own hand`; }
}

/** Neither has heard of the other. */
class BothPickUp extends Step {
  constructor(readonly card: string, readonly grip: Point) { super(); }
  check(m: Readonly<TableSketch>) { return (["ann", "bo"] as const).every((n) => !m.holding.has(n) && !m.pressing?.has(n)); }
  act(m: TableSketch, t: HarnessTable) { for (const n of ["ann", "bo"] as const) new PicksUp(n, this.card, this.grip).act(m, t); }
  toString() { return `ann and bo both pick up ${describeCard(this.card)}`; }
}

class Carries extends WithAHeldCard {
  constructor(name: Name, readonly step: Point) { super(name); }
  act(_m: TableSketch, t: HarnessTable) { (t as SimulatedSharedTabletop).carry(this.name, this.step); }
  toString() { return `${this.name} carries the card by ${this.step.x},${this.step.y}`; }
}

class DropsIt extends WithAHeldCard {
  act(m: TableSketch, t: HarnessTable) {
    m.holding.delete(this.name);
    t.count(`drop a held card: ${(t as SimulatedSharedTabletop).dropHeld(this.name)}`);
  }
  toString() { return `${this.name} drops the card`; }
}

class LetsGo extends WithAHeldCard {
  act(m: TableSketch, t: HarnessTable) {
    m.holding.delete(this.name);
    (t as SimulatedSharedTabletop).letGo(this.name);
  }
  toString() { return `${this.name} presses Escape, and the card goes back`; }
}

/** Time passes under a click, as under a drag: someone else may tap the card, or move it, before the finger comes up. */
class Presses extends Step {
  constructor(readonly name: Name, readonly card: string) { super(); }
  check(m: Readonly<TableSketch>) { return !m.holding.has(this.name) && !m.pressing?.has(this.name); }
  act(m: TableSketch, t: HarnessTable) {
    const outcome = (t as SimulatedSharedTabletop).press(this.name, this.card);
    if (outcome === "done") (m.pressing ??= new Set()).add(this.name);
    else t.note(`  (${outcome})`);
  }
  toString() { return `${this.name} presses ${describeCard(this.card)}`; }
}

class Releases extends Step {
  constructor(readonly name: Name) { super(); }
  check(m: Readonly<TableSketch>) { return !!m.pressing?.has(this.name); }
  act(m: TableSketch, t: HarnessTable) {
    m.pressing!.delete(this.name);
    t.note(`  (${(t as SimulatedSharedTabletop).release(this.name)})`);
  }
  toString() { return `${this.name} lets go: a click`; }
}

/**
 * So a return the Spine refuses has something to put back: a tap, the side that was up, a card that was face down. And
 * so a graveyard or exile has a tapped card to turn upright.
 */
class ChangesAndMoves extends PlayerActs {
  constructor(name: Name, readonly card: string, zone: string, readonly changes: readonly Change[]) { super(name, { kind: "move card to zone", card, zone }); }
  override act(m: TableSketch, t: HarnessTable) {
    for (const kind of this.changes) t.faces.player.act(this.name, { kind, card: this.card });
    super.act(m, t);
  }
  override toString() { return [...this.changes.map((kind) => `${this.name} ${describePlayerAction({ kind, card: this.card })}`), super.toString()].join(", and "); }
}

/** The other player hasn't heard, so their menu still says Transform. */
class TurnsOverWhatAnotherTransforms extends PlayerActs {
  constructor(name: Name, readonly card: string, readonly other: Name) { super(name, { kind: "turn over", card }); }
  override check(m: Readonly<TableSketch>) { return super.check(m) && !m.holding.has(this.other) && !m.pressing?.has(this.other); }
  override act(m: TableSketch, t: HarnessTable) {
    super.act(m, t);
    t.faces.player.act(this.other, { kind: "transform", card: this.card });
  }
  override toString() { return `${super.toString()}, and ${this.other}, who hasn't heard, transforms it`; }
}

class LineDies extends Step {
  constructor(readonly name: Name, readonly serverHears: boolean) { super(); }
  act(_m: TableSketch, t: HarnessTable) { if (!t.network.killLine(this.name, this.serverHears)) t.note("  (no line)"); }
  toString() { return `${this.name}'s connection dies, and ${this.serverHears ? "only the server" : "nobody"} hears`; }
}

/** Their hand is still on the table, unless the server heard the connection die. */
class DropsOnADeadLine extends PicksUp {
  constructor(name: Name, card: string, grip: Point, readonly step: Point, readonly serverHears: boolean) { super(name, card, grip); }
  override act(m: TableSketch, t: HarnessTable) {
    super.act(m, t);
    t.advance(50);
    new LineDies(this.name, this.serverHears).act(m, t);
    (t as SimulatedSharedTabletop).carry(this.name, this.step);
    if (m.holding.delete(this.name)) t.count(`drop on a dead line: ${(t as SimulatedSharedTabletop).dropHeld(this.name)}`);
  }
  override toString() { return `${super.toString()}; the connection dies, and ${this.serverHears ? "only the server" : "nobody"} hears; they drop it ${this.step.x},${this.step.y} away`; }
}

/** A discard pile with the most-clicked card under another, so a click has something to bring to the front. */
class StartsAPile extends PlayerActs {
  constructor(name: Name, readonly zone: string) { super(name, { kind: "move card to zone", card: instanceId(0, 0), zone }); }
  override act(m: TableSketch, t: HarnessTable) {
    super.act(m, t);
    t.faces.player.act(this.name, { kind: "move card to zone", card: instanceId(1, 0), zone: this.zone });
  }
  override toString() { return `${super.toString()}, and ${describeCard(instanceId(1, 0))} on top of it`; }
}

/** So they can come back near one library, side by side. */
class ReturnsTwo extends PlayerActs {
  constructor(name: Name, readonly seat: number) { super(name, { kind: "move card to zone", card: instanceId(seat, 0), zone: `library of seat-${seat}` }); }
  override act(m: TableSketch, t: HarnessTable) {
    super.act(m, t);
    t.faces.player.act(this.name, { kind: "move card to zone", card: instanceId(this.seat, 1), zone: `library of seat-${this.seat}` });
  }
  override toString() { return `${super.toString()}, and ${describeCard(instanceId(this.seat, 1))} too`; }
}

const seat = fc.integer({ min: 0, max: SEATED.length - 1 });
const nth = fc.integer({ min: 0, max: 2 });
const card = fc.oneof({ weight: 5, arbitrary: fc.tuple(seat, nth).map(([s, n]) => instanceId(s, n)) }, { weight: 1, arbitrary: seat.map(commanderInstanceId) });
/** "stack" is a spot to drop on, where the card is on the battlefield unless it never left the Stack. */
const zone = fc.oneof(
  fc.constant("stack"),
  fc.tuple(fc.constantFrom("playmat", "graveyard", "exile", "command", "library", "library"), seat).map(([z, s]) => `${z} of seat-${s}`)
);

const moves = fc.tuple(name, card, path).map(([n, card, path]) => new PlayerActs(n, { kind: "move card", card, path }));
const drops = fc.tuple(name, card, zone).map(([n, card, zone]) => new PlayerActs(n, { kind: "move card to zone", card, zone }));
/** Into the library that takes it. */
const returns = fc.tuple(name, seat, nth).map(([n, s, c]) => new PlayerActs(n, { kind: "move card to zone", card: instanceId(s, c), zone: `library of seat-${s}` }));
const grip = fc.record({ x: fc.integer({ min: -85, max: 84 }), y: fc.integer({ min: -119, max: 119 }) });
const step = fc.record({ x: fc.integer({ min: -900, max: 900 }), y: fc.integer({ min: -900, max: 900 }) });
/** cy has no seat. Her page won't let her hold a card, and the table mustn't either. */
const holder = fc.oneof({ weight: 5, arbitrary: fc.constantFrom<Name>("ann", "bo") }, { weight: 1, arbitrary: fc.constant<Name>("cy") });
/** One card is picked up most, so two hands want it at once. */
const handCommands: fc.Arbitrary<TableCommand>[] = [
  fc.tuple(holder, card, grip).map(([n, c, g]) => new PicksUp(n, c, g)),
  fc.tuple(holder, grip).map(([n, g]) => new PicksUp(n, instanceId(0, 0), g)),
  fc.tuple(fc.boolean(), card, grip, change, fc.boolean()).map(([b, c, g, ch, heard]) => new PicksUpWhatAnotherChanges(b ? "ann" : "bo", c, g, b ? "bo" : "ann", ch, heard)),
  fc.tuple(holder, card, grip, change).map(([n, c, g, ch]) => new PicksUpAndChanges(n, c, g, ch)),
  fc.tuple(card, grip).map(([c, g]) => new BothPickUp(c, g)),
  fc.tuple(holder, step).map(([n, s]) => new Carries(n, s)),
  fc.tuple(holder, step).map(([n, s]) => new Carries(n, s)),
  holder.map((n) => new DropsIt(n)),
  holder.map((n) => new DropsIt(n)),
  holder.map((n) => new LetsGo(n)),
  fc.tuple(holder, fc.boolean()).map(([n, hears]) => new LineDies(n, hears)),
  fc.tuple(holder, card, grip, step, fc.boolean()).map(([n, c, g, s, hears]) => new DropsOnADeadLine(n, c, g, s, hears)),
];

const changes = fc.uniqueArray(change, { minLength: 1, maxLength: 3 });

/** From the card's menu. Two players choose for one card at once, mostly. */
const menuChoices: fc.Arbitrary<TableCommand>[] = [
  fc.tuple(name, card, change).map(([n, card, kind]) => new PlayerActs(n, { kind, card })),
  fc.tuple(name, card, change).map(([n, card, kind]) => new PlayerActs(n, { kind, card })),
  fc.tuple(holder, change).map(([n, kind]) => new PlayerActs(n, { kind, card: instanceId(0, 0) })),
  fc.tuple(holder, change).map(([n, kind]) => new PlayerActs(n, { kind, card: instanceId(0, 0) })),
  fc.tuple(fc.boolean(), seat).map(([b, s]) => new TurnsOverWhatAnotherTransforms(b ? "ann" : "bo", instanceId(s, 0), b ? "bo" : "ann")),
];

/** One card is clicked most, so two players click it at once. */
const clicks: fc.Arbitrary<TableCommand>[] = [
  fc.tuple(holder, fc.constantFrom("graveyard of seat-0", "exile of seat-1")).map(([n, zone]) => new StartsAPile(n, zone)),
  fc.tuple(holder, fc.constantFrom("graveyard of seat-0", "exile of seat-1")).map(([n, zone]) => new StartsAPile(n, zone)),
  fc.tuple(name, card).map(([n, card]) => new PlayerActs(n, { kind: "tap", card })),
  fc.tuple(name, card).map(([n, card]) => new PlayerActs(n, { kind: "tap", card })),
  holder.map((n) => new PlayerActs(n, { kind: "tap", card: instanceId(0, 0) })),
  holder.map((n) => new PlayerActs(n, { kind: "tap", card: instanceId(0, 0) })),
  fc.tuple(holder, seat, nth, changes).map(([n, s, c, ch]) => new ChangesAndMoves(n, instanceId(s, c), `library of seat-${s}`, ch)),
  fc.tuple(holder, seat, changes).map(([n, s, ch]) => new ChangesAndMoves(n, instanceId(s, 0), `library of seat-${s}`, ch)),
  fc.tuple(holder, card, fc.constantFrom("graveyard of seat-0", "exile of seat-1"), changes).map(([n, card, zone, ch]) => new ChangesAndMoves(n, card, zone, ch)),
  holder.map((n) => new Presses(n, instanceId(0, 0))),
  holder.map((n) => new Releases(n)),
  holder.map((n) => new Releases(n)),
];

const arrives = fc.tuple(seat, nth).map(([seat, n]) => new ServerActs({ kind: "card arrives", seat, n }));

/** A game on the shared tabletop, over everything ws can do to a connection, and a Spine that isn't always there. */
export const sharedTabletopCommands: fc.Arbitrary<TableCommand>[] = [
  moves,
  moves,
  drops,
  drops,
  returns,
  returns,
  fc.tuple(holder, seat).map(([n, s]) => new ReturnsTwo(n, s)),
  ...handCommands,
  ...clicks,
  ...menuChoices,
  fc.tuple(name, tablePoint).map(([n, at]) => new PlayerActs(n, { kind: "move cursor", at })),
  arrives,
  arrives,
  fc.tuple(seat, nth).map(([s, n]) => new ServerActs({ kind: "card returns", card: instanceId(s, n) })),
  fc.constantFrom<SharedTabletopSpineMood>("listening", "listening", "down", "answers get lost", "refuses").map((m) => new SpineIs(m)),
  fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 7_000 })).map((ms) => new SpineTakes(ms)),
  fc.tuple(name, fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 15_000 }))).map(([n, late]) => new GoAway(n, late)),
  fc.tuple(name).map(([n]) => new ComeBack(n, false)),
  fc.tuple(name).map(([n]) => new ComeBack(n, false)),
  name.map((n) => new Reload(n)),
  name.map((n) => new Partition(n)),
  fc.constant(new Heal()),
  fc.tuple(name, fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 400 }))).map(([n, ms]) => new Delay(n, ms)),
  advanceMs.map((ms) => new Advance(ms)),
  advanceMs.map((ms) => new Advance(ms)),
  advanceMs.map((ms) => new Advance(ms)),
  fc.constant(new Quiesce()),
  ...everyoneDropsAndComesBack,
];

/** `settleAndCheck`, with the Spine back: then it has heard every accepted action, in order, by the right player. */
export function settleTheSharedTabletop(table: SimulatedSharedTabletop, sketch: TableSketch) {
  if (table.spine.mood !== "refuses") table.spine.mood = "listening";
  table.spine.latencyMs = 0;
  settleAndCheck(table, sketch);
  const wrong = table.model.untrueToTheSpine(table.reachedTheSpine());
  if (wrong.length) throw new Error(`The Spine hears:\n  ${wrong.join("\n  ")}${tail(table)}`);
  table.advance(3_000);
  table.quiesce();
  const { departing, spineIsBehind } = table.tabletop.table();
  if (departing.size || spineIsBehind) throw new Error(`the Spine has heard everything, and ${departing.size} cards are still on their way${spineIsBehind ? ", and the table says it's behind" : ""}${tail(table)}`);
  const diverged = table.divergence();
  if (diverged.length) throw new Error(`O1 once the Spine has heard:\n  ${diverged.join("\n  ")}${tail(table)}`);
  if (table.tabletop.untold()) throw new Error(`events never reached the Spine${tail(table)}`);
}
