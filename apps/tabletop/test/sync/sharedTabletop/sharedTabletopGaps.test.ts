import { afterEach, describe, expect, it } from "vitest";
import type { ServerMessage } from "../../../src/shared/sharedTabletop/protocol";
import { startSimulation, type Simulation } from "../simulation";
import { aSharedTabletopGame, startSimulatedSharedTabletop, uuidOf, type Evil, type SimulatedSharedTabletop } from "./simulatedSharedTabletop";

/** A tab that misses something reconnects once, says so loudly, and never stops the player. */
let sim: Simulation;
let table: SimulatedSharedTabletop;

async function aGame(evil?: Evil) {
  sim = startSimulation({ seed: 1 });
  table = startSimulatedSharedTabletop(sim, { evil });
  await aSharedTabletopGame(table);
}
afterEach(() => {
  table.end();
  sim.end();
});

const bosTurn = () => table.faces.player.act("bo", { kind: "tap", card: "s1c0" });
const errors = () => table.reports("error").map((r) => r.message);

describe("a tab that misses something", () => {
  it("shows the whole table again after one reconnect, and the server logs one error", async () => {
    await aGame();
    table.network.setLatency("ann", 50);
    bosTurn();
    table.advance(32);
    expect(table.network.dropFrame("ann", "server→client")).toBe(true);
    bosTurn();
    table.advance(500);

    expect(table.quiesce()).toBe(true);
    expect(table.divergence()).toEqual([]);
    expect(table.gaps()).toEqual([expect.objectContaining({ retried: false, noticedBy: "happened" })]);
    expect(table.reports("error")).toEqual([
      {
        message: expect.stringContaining("gap seen"),
        level: "error",
        attributes: expect.objectContaining({ error: true, "table.slug": "simulated-table", "seat.id": "seat-0", "player.name": "ann", "sync.dial": 2, "gap.retried": false, "gap.noticed_by": "happened" }),
      },
    ]);
  });

  it("notices within a ping when nothing else happens", async () => {
    await aGame();
    table.network.setLatency("ann", 50);
    bosTurn();
    table.advance(32);
    table.network.dropFrame("ann", "server→client");
    table.advance(7_000);
    expect(table.gaps()).toEqual([expect.objectContaining({ retried: false, noticedBy: "pong" })]);
    expect(table.divergence()).toEqual([]);
  });

  it("plays on when the retry doesn't help, with a second error and no third connection", async () => {
    let skipping = false;
    let anns: number[] = [1];
    // Everything ann hears happen is numbered one ahead.
    const skips: Evil = () => ({
      outgoing(message, wire) {
        if (wire.nth > 3 && !anns.includes(wire.nth)) anns.push(wire.nth);
        const m = message as unknown as ServerMessage;
        if (!skipping || !anns.includes(wire.nth) || m.type !== "happened") return message;
        return { ...message, seq: m.seq + 1 };
      },
    });
    await aGame(skips);
    skipping = true;
    bosTurn();
    table.advance(200);
    bosTurn();
    table.advance(200);

    expect(table.gaps().map((g) => g.retried)).toEqual([false, true]);
    expect(errors()).toEqual([expect.stringContaining("gap seen"), expect.stringContaining("retry did not heal the gap")]);
    expect(table.client("ann").isConnected()).toBe(true);
    expect(table.faces.player.act("ann", { kind: "move card", card: "s0c0", path: [{ x: 7, y: 0 }] })).toBe("done");
    table.advance(200);
    expect(table.faces.server.table().cards.s0c0.x).toBe(table.faces.player.table("ann").cards.s0c0.x);
    expect(table.tabletop.activeSessionCount()).toBe(3);
  });

  it("sends its actions again when one is lost on the way", async () => {
    await aGame();
    table.network.setLatency("ann", 50);
    table.faces.player.act("ann", { kind: "tap", card: "s0c0" });
    table.network.dropFrame("ann", "client→server");
    table.advance(9_000);
    expect(table.quiesce()).toBe(true);
    expect(table.faces.server.table().cards.s0c0.tapped).toBe(true);
  });
});

describe("a player's connection goes while they hold a card", () => {
  const at = () => table.faces.server.table().cards.s0c0.x;
  /** ann holds her card 200 to the right of where it lay, and bo sees it there. */
  async function annHolds() {
    await aGame();
    const lay = at();
    table.pickUp("ann", "s0c0", { x: 0, y: 0 });
    table.carry("ann", { x: 200, y: 0 });
    table.advance(50);
    expect(table.client("bo").heldBy(uuidOf("s0c0"))).toBeDefined();
    return lay;
  }
  function settled() {
    expect(table.quiesce()).toBe(true);
    expect(table.divergence()).toEqual([]);
    return { at: at(), held: table.client("bo").heldBy(uuidOf("s0c0")) !== undefined, heardBySpine: table.reachedTheSpine().length };
  }

  it("once their tab knows, the hand is empty for good, and a drop does nothing", async () => {
    const lay = await annHolds();
    table.goAway("ann", 0);
    expect(table.client("ann").holding()).toBeUndefined();
    expect(table.client("ann").drop({ x: 5, y: 5 })).toBe("lost the connection");
    expect(table.pickUp("ann", "s0c0", { x: 0, y: 0 }), "nor can they pick one up").toBe("nothing to act on");
    table.comeBack("ann", false);
    expect(settled()).toEqual({ at: lay, held: false, heardBySpine: 0 });
  });

  it("the server heard it go, and the tab didn't: a drop does nothing, and the card goes back in the tab too", async () => {
    const lay = await annHolds();
    table.network.killLine("ann", true);
    table.advance(50);
    expect(table.client("bo").heldBy(uuidOf("s0c0"))).toBeUndefined();
    expect(table.dropHeld("ann")).toBe("done");
    table.advance(10_000);
    expect(settled()).toEqual({ at: lay, held: false, heardBySpine: 0 });
  });

  it("nobody heard it go: a drop counts, once, and nobody sees the card go back first", async () => {
    const lay = await annHolds();
    table.network.killLine("ann", false);
    expect(table.dropHeld("ann")).toBe("done");
    for (let ms = 0; ms < 10_000; ms += 50) {
      table.advance(50);
      if (!table.client("bo").heldBy(uuidOf("s0c0"))) expect(table.faces.player.table("bo").cards.s0c0.x).toBeGreaterThan(lay + 199);
    }
    expect(settled()).toMatchObject({ held: false, heardBySpine: 1 });
    expect(at()).toBeGreaterThan(lay + 199);
  });

  it("the server had the drop, and its answer got lost: it counts, once", async () => {
    const lay = await annHolds();
    table.network.setLatency("ann", 100);
    table.dropHeld("ann");
    table.advance(120);
    table.network.killLine("ann", true);
    table.advance(10_000);
    expect(settled()).toMatchObject({ held: false, heardBySpine: 1 });
    expect(at()).toBeGreaterThan(lay + 199);
  });
});
