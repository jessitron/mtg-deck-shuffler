// @vitest-environment jsdom
import fc from "fast-check";
import { describe, it } from "vitest";
import { aCommanderGameInProgress, aGameInProgress, cardsComeAndGo, commanderMoves, domainCommands, dragAlongPath, EDITOR_PLAYER, letGoOfCard, pickUpCard, playCard } from "./domainCommands";
import { checkGeneratedRuns } from "./generatedRuns";
import type { SimulatedTable } from "./simulatedTable";
import { IN_FLIGHT_MS } from "./syncInvariants";
import type { Batching } from "./simulatedTime";
import { Advance, advanceMs, ComeBack, Delay, EveryoneComesBack, EveryoneDrops, failOnViolations, GoAway, name, PLAYERS, Quiesce, Reload, tail, type Name, type TableCommand, type TableSketch } from "./tableCommands";

/**
 * Hunting `cards-jump-to-entry-position` (`notes/RESEARCH-cards-jump-to-entry-position.md`):
 * several of one player's cards go back to where they landed on the Stack, as if just played,
 * with no new arrival. O5 names that "card jump".
 *
 * The generator leans on where the research points: reconnects and reloads mid-drag, pushes
 * still in flight when a connection goes, late closes, a client's connections racing each
 * other (session-id trust, on here and off elsewhere), cards arriving and leaving mid-drag,
 * other players moving the same cards.
 *
 * It caught one: a tab stuck waiting for a connect reply, unaware, loses on reload what its
 * player did meanwhile (`cardsJumpToEntryPosition.test.ts`). This run forgives that stuck tab, to
 * hunt for other ways in.
 *
 * Session-id trust breaks O1 in known ways (`FINDINGS.md`), so this run counts divergence and
 * reloads a tab left offline for good, as its player would; it holds every tab to O5 and the
 * server to O2.
 */
const RUNS = Math.max(1, Math.round(Number(process.env.SYNC_SEEDS ?? 400) / 4));

const mostlyAnn = fc.oneof({ weight: 3, arbitrary: fc.constant<Name>(EDITOR_PLAYER) }, { weight: 1, arbitrary: name });
const slowLink = fc.tuple(mostlyAnn, fc.integer({ min: 20, max: 400 })).map(([n, ms]): TableCommand => new Delay(n, ms));
const goAway = fc.tuple(mostlyAnn, fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 15_000 }))).map(([n, late]): TableCommand => new GoAway(n, late));
const comeBack = fc.tuple(mostlyAnn, fc.boolean()).map(([n, fresh]): TableCommand => new ComeBack(n, fresh));
const reload = mostlyAnn.map((n): TableCommand => new Reload(n));
const anyoneReloads = name.map((n): TableCommand => new Reload(n));
const advance = advanceMs.map((ms): TableCommand => new Advance(ms));

const huntCommands: fc.Arbitrary<TableCommand>[] = [
  ...domainCommands,
  playCard,
  playCard,
  pickUpCard,
  pickUpCard,
  dragAlongPath,
  dragAlongPath,
  dragAlongPath,
  letGoOfCard,
  ...cardsComeAndGo,
  ...cardsComeAndGo,
  slowLink,
  slowLink,
  goAway,
  goAway,
  comeBack,
  comeBack,
  reload,
  reload,
  anyoneReloads,
  advance,
  advance,
  fc.constant<TableCommand>(new Quiesce()),
];

function settleAndHunt(table: SimulatedTable, sketch: TableSketch) {
  table.network.heal();
  for (const n of sketch.away) table.comeBack(n, false);
  for (const n of table.crashed()) {
    table.count("Editor crashed");
    table.reload(n);
  }
  if (!table.quiesce()) throw new Error(`never quiesced at the end${tail(table)}`);
  if (table.stranded().length) table.advance(IN_FLIGHT_MS);
  for (const n of table.stranded()) {
    table.count("stranded; the player reloads");
    table.reload(n);
  }
  if (!table.quiesce()) throw new Error(`never quiesced after reloading stranded tabs${tail(table)}`);
  if (table.stranded().length) table.count("stranded again");
  if (table.divergence().length) table.count("diverged");
  table.invariants.checkPresence("at the end");
  table.invariants.checkFlickers("at the end");
  for (const line of table.invariants.flickers()) {
    table.count("flicker: a tab's own unacknowledged write dropped for a moment");
    table.note(`(healed) ${line}`);
  }
  for (const line of table.invariants.pinnedPaths()) {
    table.count("a pinned path");
    table.note(`(pinned) ${line}`);
  }
  failOnViolations(table, "the end");
}

describe.each<Batching>(["browser", "test"])("hunting card-jump: O5 with session-id trust in play, %s batching", (batching) => {
  it("no tab sees a card go back to where it arrived", () =>
    checkGeneratedRuns({ label: "card-jump hunt", batching, commands: huntCommands, runs: RUNS, setUp: aGameInProgress, tableOptions: { opensRace: true, forgiveStuckTabs: true }, settle: settleAndHunt }), 300_000);
});

/**
 * Prod's shape: the one card-jump still in Honeycomb (2026-12-07, `FINDINGS.md`, "Against prod")
 * had every player drop at once, twice within seconds, the server prune their sessions together,
 * and reconnects land while old sessions were still registered. No reload. So: the whole table's
 * network drops, closes reach the server late or never, outages run past tldraw's idle timeout
 * (20 s, then 5 s to prune) or come back quickly; players drag several cards at once and send
 * commanders home, often right before or during the outage. The network delivers twice a frame,
 * so a connect reply can land between a drag's move and the frame that pushes it.
 */
const closeLateBy = fc.oneof(fc.constant(0), fc.integer({ min: 500, max: 8_000 }), fc.integer({ min: 30_000, max: 40_000 }));
const everyoneDrops = fc.array(closeLateBy, { minLength: PLAYERS.length, maxLength: PLAYERS.length }).map((late): TableCommand => new EveryoneDrops(late));
const everyoneComesBack = fc.constant<TableCommand>(new EveryoneComesBack());
const outage = fc
  .oneof({ weight: 3, arbitrary: fc.integer({ min: 16, max: 2_000 }) }, { weight: 2, arbitrary: fc.integer({ min: 2_000, max: 8_000 }) }, { weight: 2, arbitrary: fc.integer({ min: 20_000, max: 32_000 }) })
  .map((ms): TableCommand => new Advance(ms));

const prodShapeCommands: fc.Arbitrary<TableCommand>[] = [
  ...domainCommands,
  ...commanderMoves,
  ...commanderMoves,
  ...commanderMoves,
  pickUpCard,
  dragAlongPath,
  dragAlongPath,
  letGoOfCard,
  ...cardsComeAndGo,
  everyoneDrops,
  everyoneDrops,
  everyoneDrops,
  everyoneComesBack,
  everyoneComesBack,
  everyoneComesBack,
  comeBack,
  slowLink,
  outage,
  outage,
  outage,
  advance,
  fc.constant<TableCommand>(new Quiesce()),
];

/** Opt in with `SYNC_PROD_SHAPE=1`: it still finds unpinned paths, and shrinking them takes minutes (`SYNC_NO_SHRINK=1` skips that). */
describe.skipIf(!process.env.SYNC_PROD_SHAPE).each<Batching>(["browser"])("hunting card-jump in prod's shape: the whole table drops at once, %s batching", (batching) => {
  it("no tab sees a card go back to where it arrived", () =>
    checkGeneratedRuns({
      label: "card-jump hunt, prod's shape",
      batching,
      stepsPerFrame: 2,
      commands: prodShapeCommands,
      runs: RUNS,
      setUp: aCommanderGameInProgress,
      tableOptions: { opensRace: true, forgiveStuckTabs: true },
      settle: settleAndHunt,
    }), 600_000);
});
