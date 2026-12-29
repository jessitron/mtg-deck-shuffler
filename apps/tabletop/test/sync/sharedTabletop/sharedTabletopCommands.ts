import fc from "fast-check";
import { path, tablePoint } from "../domainCommands";
import type { HarnessTable } from "../harnessTable";
import {
  Advance,
  advanceMs,
  ComeBack,
  Delay,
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
  type TableCommand,
  type TableSketch,
} from "../tableCommands";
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
const arrives = fc.tuple(seat, nth).map(([seat, n]) => new ServerActs({ kind: "card arrives", seat, n }));

/** A game on the shared tabletop, over everything ws can do to a connection, and a Spine that isn't always there. */
export const sharedTabletopCommands: fc.Arbitrary<TableCommand>[] = [
  moves,
  moves,
  drops,
  drops,
  returns,
  returns,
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
  if (table.tabletop.untold()) throw new Error(`events never reached the Spine${tail(table)}`);
}
