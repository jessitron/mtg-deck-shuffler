import { FRAME_MS } from "../simulatedTime";
import { startSimulation } from "../simulation";
import { differingEntities } from "../tableState";
import { aSharedTabletopGame, startSimulatedSharedTabletop, type Evil, type SimulatedSharedTabletop } from "./simulatedSharedTabletop";

/** Objectives 1 and 7 on the shared tabletop: each plays one scene, and returns what's wrong. */
async function scene(evil: Evil | undefined, play: (table: SimulatedSharedTabletop) => string[]): Promise<string[]> {
  const sim = startSimulation({ seed: 0 });
  const table = startSimulatedSharedTabletop(sim, { evil });
  try {
    await aSharedTabletopGame(table);
    return play(table);
  } finally {
    table.end();
    sim.end();
  }
}

/** The first table a joining or reloading tab shows is the server's. */
export const checkJoin = (evil?: Evil) =>
  scene(evil, (table) => {
    const wrong: string[] = [];
    const firstLook = (name: string, how: string) => {
      for (let i = 0; i < 200 && !table.client(name).table(); i++) table.advance(FRAME_MS);
      if (!table.client(name).table()) return void wrong.push(`${name} ${how} and never gets a table`);
      const differs = differingEntities(table.faces.server.table(), table.faces.player.table(name));
      if (!table.client(name).table()!.spineIsBehind) differs.push("whether the Spine is behind");
      if (differs.length) wrong.push(`${name} ${how}, and the first table shown is wrong about ${differs.join(", ")}`);
    };
    // A returned card waits for a Spine that's down.
    table.spine.mood = "down";
    table.faces.player.act("ann", { kind: "move card to zone", card: "s0c1", zone: "library of seat-0" });
    table.advance(5_000);
    if (!table.tabletop.table().departing.size) wrong.push("the returned card isn't on its way");
    table.network.setLatency("cy", 40);
    table.reload("cy");
    firstLook("cy", "joins");
    table.reload("bo");
    firstLook("bo", "reloads");
    return wrong;
  });

/** The fourth connection is a tab on an old build: ann's, reloading. */
const withAnOldTab =
  (evil?: Evil): Evil =>
  () => {
    const tricks = evil?.() ?? {};
    return {
      ...tricks,
      incoming(message, wire) {
        const aged = message.type === "hello" && wire.nth === 4 ? { ...message, protocol: 0 } : message;
        return tricks.incoming ? tricks.incoming(aged, wire) : aged;
      },
    };
  };

/** An out-of-date tab is told so, and nothing it does reaches the table. */
export const checkRefusal = (evil?: Evil) =>
  scene(withAnOldTab(evil), (table) => {
    const wrong: string[] = [];
    const before = table.faces.server.table();
    table.reload("ann");
    table.advance(FRAME_MS * 4);
    if (table.client("ann").table()) table.faces.player.act("ann", { kind: "move card", card: "s0c0", path: [{ x: 10, y: 0 }] });
    table.quiesce();
    if (!table.rejected().length) wrong.push("the out-of-date tab isn't told to reload");
    const touched = differingEntities(before, table.faces.server.table());
    if (touched.length) wrong.push(`the out-of-date tab changed ${touched.join(", ")}`);
    if (table.divergence().length || table.stranded().length) wrong.push("the other players don't have the table");
    return wrong;
  });
