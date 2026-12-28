// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { createShapeId } from "@tldraw/tlschema";
import { cardShapeId } from "../../src/shared/mtgCardShape";
import { getRoomRegistry } from "../../src/server/rooms";
import { aCommanderGameInProgress } from "./domainCommands";
import { undo } from "./playerActions";
import type { ReturnHandler } from "./simulatedHttp";
import { FRAME_MS, type Batching } from "./simulatedTime";
import { startSimulatedTable, type SimulatedTable } from "./simulatedTable";
import { startSimulation, type Simulation } from "./simulation";
import { startSpineHears } from "./spineHears";
import { checkSpineRuns } from "./spineRuns";
import type { PlayerAction, TableFaces } from "./tableFaces";
import { commanderInstanceId, instanceId } from "./tableSetting";
import { tldrawFaces } from "./tldrawFaces";
import { startSpineSide, type SpineSide } from "./tldrawSpine";

const RUNS = Math.max(1, Math.round(Number(process.env.SYNC_SEEDS ?? 400) / 4));
const ANNS_LIBRARY = "library of seat-0";
const BOS_LIBRARY = "library of seat-1";

describe("the oracle", () => {
  it("catches an action the Spine never heard, one it heard under the wrong name, and one that isn't so", () => {
    const hears = startSpineHears();
    hears.observe(["bolt", "bear", "elf"]);
    for (const c of ["bolt", "bear", "elf"]) hears.playerReturns("ann", c);
    hears.observe(["elf"]);
    const report = hears.check([
      { player: "bo", card: "bear", arrival: 1 },
      { player: "ann", card: "elf", arrival: 1 },
    ]);
    expect(report.missed).toEqual([expect.stringContaining("bolt")]);
    expect(report.misnamed).toEqual([expect.stringContaining("the Spine heard bo did")]);
    expect(report.untrue).toEqual([expect.stringContaining("elf")]);
  });

  it("lets duplicates pass, and holds each arrival of a card to its own return", () => {
    const hears = startSpineHears();
    const once = { player: "ann", card: "bolt", arrival: 1 };
    for (const cards of [["bolt"], [], ["bolt"], []]) {
      hears.playerReturns("ann", "bolt");
      hears.observe(cards);
    }
    expect(hears.check([once, once]).missed).toEqual([expect.stringContaining("arrival 2")]);
    expect(hears.check([once, once, { ...once, arrival: 2 }])).toEqual({ missed: [], misnamed: [], untrue: [], pinned: [] });
  });
});

describe.each<Batching>(["browser", "test"])("tldraw tells the Spine, %s batching", (batching) => {
  let sim: Simulation;
  let table: SimulatedTable;
  let side: SpineSide;
  let faces: TableFaces;

  async function aTable(returnHandler?: ReturnHandler) {
    sim = startSimulation({ seed: 5, batching });
    table = startSimulatedTable(sim);
    await aCommanderGameInProgress(table);
    side = startSpineSide(sim, table, { returnHandler });
    faces = tldrawFaces(table);
  }

  afterEach(() => {
    side.end();
    table.end();
    sim.end();
  });

  const annReturns = (card: string, zone: string) => {
    side.hears.playerReturns("ann", card);
    expect(faces.player.act("ann", { kind: "move card to zone", card, zone })).toBe("done");
  };
  const settled = async () => {
    expect(await side.quiesce()).toBe(true);
    expect(table.divergence()).toEqual([]);
    return side.report();
  };
  const cardRecord = (card: string) => table.syncTable.records().find((r) => r.id === cardShapeId(card)) as any;
  const CLEAN = { missed: [], misnamed: [], untrue: [], pinned: [] };

  const annsCard = instanceId(0, 1);
  const bosCard = instanceId(1, 1);

  it("hears a card go back to its library, and the card leaves the table", async () => {
    await aTable();
    annReturns(annsCard, ANNS_LIBRARY);
    expect(await settled()).toEqual(CLEAN);
    expect(side.heard()).toEqual([{ player: "ann", card: annsCard, arrival: 1 }]);
    expect(cardRecord(annsCard)).toBeUndefined();
  });

  it("hears nothing about a card its library won't take, and the card stays", async () => {
    await aTable();
    annReturns(annsCard, BOS_LIBRARY);
    annReturns(commanderInstanceId(0), ANNS_LIBRARY);
    expect(await settled()).toEqual(CLEAN);
    expect(side.heard()).toEqual([]);
    expect(cardRecord(annsCard)).toBeDefined();
  });

  it("a Spine that's down leaves the card on the table, and dragging it again returns it", async () => {
    await aTable();
    side.spine.mood = "down";
    annReturns(annsCard, ANNS_LIBRARY);
    expect(await settled()).toEqual(CLEAN);
    expect(side.heard()).toEqual([]);
    expect(cardRecord(annsCard)).toMatchObject({ opacity: 1 });

    side.spine.mood = "listening";
    annReturns(annsCard, ANNS_LIBRARY);
    expect(await settled()).toEqual(CLEAN);
    expect(side.heard()).toHaveLength(1);
    expect(cardRecord(annsCard)).toBeUndefined();
  });

  it("a card's counter and note stay on the table when it goes back", async () => {
    await aTable();
    const riders = ["mtg-counter", "note"].map((type) => ({ id: createShapeId(`rider-${type}`), type, parentId: cardShapeId(annsCard), x: 130, y: 190 }));
    table.editorClient("ann").editor().createShapes(riders as never);
    table.quiesce();
    expect(faces.server.table().cards[annsCard]).toMatchObject({ counters: [expect.any(String)], notes: [""] });
    annReturns(annsCard, ANNS_LIBRARY);
    expect(await settled()).toEqual(CLEAN);
    expect(side.heard()).toHaveLength(1);
    const left = table.syncTable.records() as any[];
    for (const rider of riders) expect(left.find((r) => r.id === rider.id)?.parentId).toMatch(/^page:/);
  });

  it("the oracle catches a server that says yes and never tells the Spine", async () => {
    await aTable(async (_req, res) => void res.status(200).json({ ok: true }));
    annReturns(annsCard, ANNS_LIBRARY);
    expect((await settled()).missed).toEqual([expect.stringContaining(annsCard)]);
  });

  it("KNOWN FAILURE: the Spine hears of no action but a card going back to its library", async () => {
    await aTable();
    const actions: PlayerAction[] = [
      { kind: "move card", card: annsCard, path: [{ x: 60, y: 40 }] },
      { kind: "move card to zone", card: annsCard, zone: "playmat of seat-0" },
      { kind: "tap", card: annsCard },
      { kind: "paste image", image: "img0", at: { x: 900, y: 900 } },
      { kind: "move image", image: "img0", path: [{ x: 20, y: 0 }] },
      { kind: "resize image", image: "img0", scale: 1.25 },
      { kind: "rotate image", image: "img0", degrees: 15 },
      { kind: "delete image", image: "img0" },
    ];
    for (const action of actions) {
      expect([action.kind, faces.player.act("ann", action)]).toEqual([action.kind, "done"]);
      await side.quiesce();
    }
    expect(side.spine.heard()).toEqual([]);
  });

  it("SURPRISE: the Spine hears that the library's owner returned the card, whoever dragged it", async () => {
    await aTable();
    annReturns(bosCard, BOS_LIBRARY);
    expect((await settled()).misnamed).toEqual([`ann returned ${bosCard} (arrival 1), and the Spine heard bo did`]);
  });

  it("SURPRISE: a reload mid-swallow leaves an invisible card, and that card can't arrive again", async () => {
    await aTable();
    side.http.latency.serverToSpine = 400;
    annReturns(annsCard, ANNS_LIBRARY);
    await side.advance(700);
    table.reload("ann");
    expect((await settled()).untrue).toEqual([expect.stringContaining(annsCard)]);
    expect(cardRecord(annsCard)).toMatchObject({ opacity: 0, props: { w: 1, h: 1 } });
    const [room] = getRoomRegistry().values();
    expect(room.hasInstance(annsCard)).toBe(true);
  });

  it("SURPRISE: when the Spine's answer gets lost, the card stays, and dragging it again is a second event", async () => {
    await aTable();
    side.spine.mood = "answers get lost";
    annReturns(annsCard, ANNS_LIBRARY);
    expect((await settled()).untrue).toHaveLength(1);
    expect(cardRecord(annsCard)).toMatchObject({ opacity: 1 });

    side.spine.mood = "listening";
    annReturns(annsCard, ANNS_LIBRARY);
    expect(await settled()).toEqual(CLEAN);
    const ids = side.spine.heard().map((h) => h.envelope.id);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
  });

  it("SURPRISE: a slow swallow deletes the card after it went back and arrived again, and the Spine never hears", async () => {
    await aTable();
    side.http.latency.serverToSpine = 1_500;
    annReturns(annsCard, ANNS_LIBRARY);
    await side.advance(600);
    side.hears.serverReturns(annsCard);
    expect(await faces.server.act({ kind: "card returns", card: annsCard })).toBe("landed");
    await side.advance(FRAME_MS * 4);
    expect(await faces.server.act({ kind: "card arrives", seat: 0, n: 1 })).toBe("landed");
    const { missed, pinned } = await settled();
    expect(missed).toEqual([]);
    expect(pinned).toEqual([expect.stringContaining("arrival 2")]);
    expect(cardRecord(annsCard)).toBeUndefined();
  });

  it("SURPRISE: a delete the tab never heard acknowledged is sent again on reconnect, and takes the card's next arrival", async () => {
    await aTable();
    table.network.setLatency("ann", 100);
    annReturns(annsCard, ANNS_LIBRARY);
    for (let i = 0; i < 100 && cardRecord(annsCard); i++) await side.advance(FRAME_MS);
    expect(cardRecord(annsCard)).toBeUndefined();
    table.goAway("ann", 0);
    expect(await faces.server.act({ kind: "card arrives", seat: 0, n: 1 })).toBe("landed");
    await side.advance(FRAME_MS * 4);
    expect(cardRecord(annsCard)).toBeDefined();
    table.comeBack("ann", false);
    expect((await settled()).pinned).toEqual([expect.stringContaining("arrival 2")]);
    expect(cardRecord(annsCard)).toBeUndefined();
    expect(side.heard()).toHaveLength(1);
  });

  it("SURPRISE: undo brings back a card the Spine heard go back", async () => {
    await aTable();
    annReturns(annsCard, ANNS_LIBRARY);
    expect(await settled()).toEqual(CLEAN);
    expect(undo(table.editorClient("ann"))).toBe(true);
    await settled();
    expect(cardRecord(annsCard)).toBeDefined();
  });
});

it.each<Batching>(["browser", "test"])("every return the table accepts reaches the Spine, over generated play, %s batching", (batching) => checkSpineRuns(batching, RUNS), 300_000);

it("same seed, same Spine log", async () => {
  const played = async () => {
    const sim = startSimulation({ seed: 11 });
    const table = startSimulatedTable(sim);
    await aCommanderGameInProgress(table);
    const side = startSpineSide(sim, table);
    try {
      for (const [card, zone] of [[instanceId(0, 1), ANNS_LIBRARY], [instanceId(1, 1), BOS_LIBRARY]]) {
        tldrawFaces(table).player.act("ann", { kind: "move card to zone", card, zone });
        await side.advance(300);
      }
      await side.quiesce();
      return side.spine.heard().map(({ envelope: { id: _id, occurredAt, ...rest } }) => ({ ...rest, at: Date.parse(occurredAt!) - sim.startedAt }));
    } finally {
      side.end();
      table.end();
      sim.end();
    }
  };
  const first = await played();
  expect(first).toHaveLength(2);
  expect(await played()).toEqual(first);
});
