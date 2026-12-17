// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { playOpeningCards } from "./domainCommands";
import { dragAlong, dragTo, letGo, pickUp, selectAround, selectArea, undo } from "./playerActions";
import type { Batching } from "./simulatedTime";
import { startSimulatedTable, type SimulatedTable } from "./simulatedTable";
import { startSimulation, type Simulation } from "./simulation";
import { playedCardId, setTheTable, zoneId } from "./tableSetting";
import { tldrawFaces } from "./tldrawFaces";
import { slotId } from "./wireOps";

/**
 * What generated runs with an Editor client found tldraw doing, each kept as the shrunk trace
 * that shows it. Like `tldrawSyncQuirks.test.ts`: these pass while tldraw behaves this way, and
 * each is a question for Jess, not a spec.
 */
describe.each<Batching>(["browser", "test"])("tldraw Editor quirks, %s batching", (batching) => {
  let sim: Simulation;
  let table: SimulatedTable;

  afterEach(() => {
    table.end();
    sim.end();
  });

  it("SURPRISE: a binding that lands while the Editor's delete of its shape is unacknowledged is deleted on that client only (a side effect during rebase is never pushed), and it never converges", async () => {
    sim = startSimulation({ seed: 0, batching });
    table = startSimulatedTable(sim);
    table.join("ann", "editor");
    table.join("bo");
    expect(table.quiesce()).toBe(true);
    const binding = slotId(6);

    table.network.setLatency("ann", 200);
    table.edit("ann", [{ op: "putHuge", chars: 1000 }]);
    expect(table.quiesce()).toBe(true);

    expect(undo(table.editorClient("ann"))).toBe(true);
    await table.serverWrite([{ op: "put", slot: 6, variant: 0 }]);

    expect(table.quiesce()).toBe(true);
    table.advance(60_000);
    expect(table.syncTable.records().some((r) => r.id === binding)).toBe(true);
    expect(table.client("bo").store.get(binding as never)).toBeDefined();
    expect(table.client("ann").store.get(binding as never)).toBeUndefined();
    // Neither end of the binding is on the table, so the table's domain view has no place for it: O1 can't see this one.
    expect(table.divergence()).toEqual([]);
  });

  it("SURPRISE: when the card a drag hovers over is removed by someone else, the Editor's drag timer throws and the Editor crashes (a browser shows tldraw's crash screen)", async () => {
    sim = startSimulation({ seed: 0, batching });
    table = startSimulatedTable(sim);
    table.join("ann", "editor");
    table.join("bo");
    expect(table.quiesce()).toBe(true);
    await table.writeOnServer(setTheTable(2));
    await playOpeningCards(table);
    expect(table.quiesce()).toBe(true);
    const ann = table.editorClient("ann");
    const editor = ann.editor();

    expect(pickUp(ann, playedCardId(0, 0))).toBe(true);
    dragAlong(ann, [{ x: 0, y: 40 }, { x: 0, y: 40 }], () => table.advance(16));
    const underneath = editor.getDraggingOverShape(editor.inputs.getCurrentPagePoint(), editor.getSelectedShapes())!;
    expect(editor.getPath()).toBe("select.translating");
    expect(underneath.type).toBe("mtg-card");
    expect(editor.getSelectedShapeIds()).not.toContain(underneath.id);

    await table.writeOnServer([{ kind: "remove", id: underneath.id }]);
    table.advance(1_500);
    expect(editor.getShape(underneath.id)).toBeUndefined();
    expect(table.logged().filter((l) => l.startsWith("uncaught: Cannot read properties of undefined")).length).toBeGreaterThan(0);
    expect(ann.crash()).toBeInstanceOf(TypeError);
    expect(editor.getPath()).toBe("select.translating");
    expect(table.quiesce()).toBe(true);
    expect(table.divergence()).toEqual([]);
  });

  it("SURPRISE: when an arrow in a dragged selection is removed by someone else, the next pointer move throws in ArrowShapeUtil.onTranslate, and the Editor crashes; with browser batching, where it had moved the cards never reaches the server", async () => {
    sim = startSimulation({ seed: 0, batching });
    table = startSimulatedTable(sim);
    table.join("ann", "editor");
    table.join("bo");
    expect(table.quiesce()).toBe(true);
    await table.writeOnServer(setTheTable(2));
    await playOpeningCards(table);
    expect(table.quiesce()).toBe(true);
    const ann = table.editorClient("ann");
    const editor = ann.editor();
    const arrow = slotId(5);
    table.movePointer("bo", 0, 0);
    expect(table.quiesce()).toBe(true);

    table.edit("ann", [{ op: "put", slot: 5, variant: 0 }]);
    selectArea(ann, { x: 0, y: 494 }, { x: 0, y: 0 });
    expect(editor.getSelectedShapeIds()).toEqual([playedCardId(0, 0), arrow, playedCardId(0, 1)]);
    table.advance(16);
    await table.serverWrite([{ op: "remove", slot: 5 }]);

    dragTo(ann, playedCardId(0, 0), editor.getShapePageBounds(zoneId("graveyard", 0))!.center, 4, () => table.advance(16));
    expect(ann.crash()).toBeInstanceOf(TypeError);
    expect(table.logged().some((l) => l.startsWith("uncaught: Cannot read properties of undefined (reading 'id')"))).toBe(true);

    expect(table.quiesce()).toBe(true);
    const onServer = table.syncTable.records().find((r) => r.id === playedCardId(0, 0));
    if (batching === "browser") expect(editor.getShape(playedCardId(0, 0))).not.toEqual(onServer);
    else expect(editor.getShape(playedCardId(0, 0))).toEqual(onServer);
    expect(table.crashed()).toEqual(["ann"]);
    table.reload("ann");
    expect(table.quiesce()).toBe(true);
    expect(table.divergence()).toEqual([]);
  });

  /**
   * Shrunk trace: ann's card0 goes back to its library · ann selects ann's card0 and ann's card1,
   * and drags them along 1 point · everyone's network drops · cy points at 0,0 · everyone's
   * network comes back.
   */
  it("SURPRISE: when a card in a dragged selection is removed by someone else, letting go throws: tldraw calls onTranslateEnd with no current shape, and the card's zone check reads it; the Editor crashes, and after a reconnect the others never see its cursor again", async () => {
    sim = startSimulation({ seed: 0, batching });
    table = startSimulatedTable(sim);
    table.join("ann", "editor");
    table.join("bo");
    expect(table.quiesce()).toBe(true);
    await table.writeOnServer(setTheTable(2));
    await playOpeningCards(table);
    table.movePointer("bo", 0, 0);
    expect(table.quiesce()).toBe(true);
    const ann = table.editorClient("ann");
    const cards = [playedCardId(0, 0), playedCardId(0, 1)];

    await tldrawFaces(table).server.act({ kind: "card returns", card: "s0c0" });
    expect(selectAround(ann, cards as never)).toBe(true);
    expect(pickUp(ann, cards[0] as never)).toBe(true);
    dragAlong(ann, [{ x: 0, y: 18 }], () => table.advance(16));
    for (let i = 0; i < 20 && ann.editor().getShape(cards[0] as never); i++) table.advance(16);
    expect(ann.editor().getShape(cards[0] as never)).toBeUndefined();
    expect(ann.crash()).toBeNull();
    letGo(ann);
    expect(ann.crash()).toBeInstanceOf(TypeError);
    expect(table.logged()).toContain("uncaught: Cannot read properties of undefined (reading 'id')");
    expect(table.quiesce()).toBe(true);
    expect(table.client("bo").store.allRecords().some((r) => r.typeName === "instance_presence" && (r as any).userName === "ann")).toBe(true);

    table.goAway("ann", 0);
    table.goAway("bo", 0);
    table.advance(10_000);
    table.comeBack("ann", false);
    table.comeBack("bo", false);
    expect(table.quiesce()).toBe(true);
    expect(table.client("ann").sync.isConnectedToRoom).toBe(true);
    expect(table.client("bo").store.allRecords().some((r) => r.typeName === "instance_presence" && (r as any).userName === "ann")).toBe(false);
  });
});
