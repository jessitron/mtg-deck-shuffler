// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { tableSchema } from "../../src/server/tableSchema";
import type { MtgCardShape } from "../../src/shared/mtgCardShape";
import { adjustLife, clickCard, dragTo, turnOver, undo } from "./playerActions";
import type { Batching } from "./simulatedTime";
import { startSimulatedTable, type SimulatedTable } from "./simulatedTable";
import { startSimulation, type Simulation } from "./simulation";
import { cardPlayed, lifeCounterId, playedCardId, setTheTable, zoneId } from "./tableSetting";

describe.each<Batching>(["browser", "test"])("a tab running the Editor, %s batching", (batching) => {
  let sim: Simulation;
  let table: SimulatedTable;

  async function seat() {
    sim = startSimulation({ seed: 7, batching });
    table = startSimulatedTable(sim);
    table.join("ann", "editor");
    table.join("bo");
    expect(table.quiesce()).toBe(true);
    await table.writeOnServer(setTheTable(2));
    await table.writeOnServer([cardPlayed(table.syncTable.records(), 0, 0)]);
    expect(table.quiesce()).toBe(true);
  }

  afterEach(() => {
    table.end();
    sim.end();
  });

  const cardOnServer = (id: string) => table.syncTable.records().find((r) => r.id === id) as MtgCardShape;

  it("builds the schema the server holds", () => {
    sim = startSimulation({ seed: 7, batching });
    table = startSimulatedTable(sim);
    table.join("ann", "editor");
    expect(table.client("ann").store.schema.serialize()).toEqual(tableSchema.serialize());
  });

  it("drags a card to the graveyard; the zone lands on the server and the headless client", async () => {
    await seat();
    const ann = table.editorClient("ann");
    const id = playedCardId(0, 0);
    const graveyard = ann.editor().getShapePageBounds(zoneId("graveyard", 0))!.center;

    expect(dragTo(ann, id, graveyard, 6, () => table.advance(16))).toBe(true);
    expect(table.quiesce()).toBe(true);

    expect(cardOnServer(id).meta).toEqual({ zone: "graveyard" });
    expect(table.divergence()).toEqual([]);
    expect(table.model.violations()).toEqual([]);
  });

  it("taps by click, turns over from the menu, adjusts life, and undoes", async () => {
    await seat();
    const ann = table.editorClient("ann");
    const id = playedCardId(0, 0);

    expect(clickCard(ann, id)).toBe(true);
    expect(table.quiesce()).toBe(true);
    expect(cardOnServer(id).props.tapped).toBe(true);

    expect(turnOver(ann, id)).toBe(true);
    expect(adjustLife(ann, lifeCounterId(0), -3)).toBe(true);
    expect(table.quiesce()).toBe(true);
    expect(cardOnServer(id).props.faceDown).toBe(true);
    expect((table.syncTable.records().find((r) => r.id === lifeCounterId(0)) as any).props.value).toBe(37);

    expect(undo(ann)).toBe(true);
    expect(table.quiesce()).toBe(true);
    expect((table.syncTable.records().find((r) => r.id === lifeCounterId(0)) as any).props.value).toBe(40);
    expect(table.divergence()).toEqual([]);
    expect(table.model.violations()).toEqual([]);
  });
});
