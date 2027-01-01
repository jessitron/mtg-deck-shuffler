// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { aGameInProgress } from "./domainCommands";
import type { Batching } from "./simulatedTime";
import { startSimulatedTable, type SimulatedTable } from "./simulatedTable";
import { startSimulation, type Simulation } from "./simulation";
import type { TableFaces } from "./tableFaces";
import { instanceId } from "./tableSetting";
import { tldrawFaces } from "./tldrawFaces";

/** The tldraw adapter's faces do what they say: each action shows in the table every tab and the server see. */
describe.each<Batching>(["browser", "test"])("tldraw's faces, %s batching", (batching) => {
  let sim: Simulation;
  let table: SimulatedTable;
  let faces: TableFaces;

  async function aTable() {
    sim = startSimulation({ seed: 3, batching });
    table = startSimulatedTable(sim);
    await aGameInProgress(table);
    faces = tldrawFaces(table);
  }

  afterEach(() => {
    table.end();
    sim.end();
  });

  /** Quiet, every tab agrees with the server; then the server's table. */
  function settled() {
    expect(table.quiesce()).toBe(true);
    expect(table.divergence()).toEqual([]);
    expect(table.model.violations()).toEqual([]);
    expect(table.invariants.violations()).toEqual([]);
    return faces.server.table();
  }

  const card = instanceId(0, 1);
  const image = (name: string) => `shape:image-${name}`;

  describe.each(["ann", "bo"])("%s's tab", (player) => {
    it("taps a card and untaps it", async () => {
      await aTable();
      expect(faces.player.act(player, { kind: "tap", card })).toBe("done");
      expect(faces.player.table(player).cards[card].tapped).toBe(true);
      expect(settled().cards[card].tapped).toBe(true);
      expect(faces.player.act(player, { kind: "tap", card })).toBe("done");
      expect(settled().cards[card].tapped).toBe(false);
    });

    it("turns a card face down and up, and can't transform one with no printed back", async () => {
      await aTable();
      expect(faces.player.act(player, { kind: "transform", card })).toBe("nothing to act on");
      expect(faces.player.act(player, { kind: "turn over", card })).toBe("done");
      expect(settled().cards[card]).toMatchObject({ face: "front", faceDown: true });
      expect(faces.player.act(player, { kind: "turn over", card })).toBe("done");
      expect(settled().cards[card]).toMatchObject({ face: "front", faceDown: false });
    });

    it("moves a card along a path, and into a zone", async () => {
      await aTable();
      const before = faces.server.table().cards[card];
      expect(faces.player.act(player, { kind: "move card", card, path: [{ x: 40, y: 0 }, { x: 0, y: 30 }] })).toBe("done");
      const moved = settled().cards[card];
      expect(moved.x).toBeCloseTo(before.x + 40);
      expect(moved.y).toBeCloseTo(before.y + 30);

      expect(faces.player.act(player, { kind: "move card to zone", card, zone: "graveyard of seat-0" })).toBe("done");
      expect(settled().cards[card].zone).toBe("graveyard of seat-0");
    });

    it("pastes an image, moves it, resizes it, rotates it, and deletes it", async () => {
      await aTable();
      expect(faces.player.act(player, { kind: "paste image", image: "img0", at: { x: 900, y: 900 } })).toBe("done");
      const pasted = settled().shapes[image("img0")];
      expect(pasted).toMatchObject({ kind: "image", rotation: 0, attachedTo: [] });

      expect(faces.player.act(player, { kind: "move image", image: "img0", path: [{ x: -50, y: 20 }] })).toBe("done");
      const moved = settled().shapes[image("img0")];
      expect(moved.x).toBeCloseTo(pasted.x - 50);
      expect(moved.y).toBeCloseTo(pasted.y + 20);

      expect(faces.player.act(player, { kind: "resize image", image: "img0", scale: 1.5 })).toBe("done");
      const resized = settled().shapes[image("img0")];
      expect(resized.w).toBeCloseTo(pasted.w! * 1.5);
      expect(resized.h).toBeCloseTo(pasted.h! * 1.5);

      expect(faces.player.act(player, { kind: "rotate image", image: "img0", degrees: 90 })).toBe("done");
      expect(settled().shapes[image("img0")].rotation).toBeCloseTo(Math.PI / 2);

      expect(faces.player.act(player, { kind: "delete image", image: "img0" })).toBe("done");
      expect(settled().shapes[image("img0")]).toBeUndefined();
    });

    it("has nothing to act on for a card or image that isn't there", async () => {
      await aTable();
      expect(faces.player.act(player, { kind: "tap", card: "nobody" })).toBe("nothing to act on");
      expect(faces.player.act(player, { kind: "rotate image", image: "img9", degrees: 10 })).toBe("nothing to act on");
    });
  });

  it("the server face lands a card on the Stack and takes it back to its library", async () => {
    await aTable();
    expect(await faces.server.act({ kind: "card arrives", seat: 1, n: 2 })).toBe("landed");
    expect(settled().cards[instanceId(1, 2)].zone).toBe("stack");
    expect(await faces.server.act({ kind: "card arrives", seat: 1, n: 2 })).toBe("nothing to act on");

    expect(await faces.server.act({ kind: "card returns", card: instanceId(1, 2) })).toBe("landed");
    expect(settled().cards[instanceId(1, 2)]).toBeUndefined();
    expect(await faces.server.act({ kind: "card returns", card: instanceId(1, 2) })).toBe("nothing to act on");
  });
});
