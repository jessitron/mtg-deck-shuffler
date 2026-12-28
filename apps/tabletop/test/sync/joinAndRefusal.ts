import type { SyncTable, SyncTableOptions } from "../../src/server/syncTable";
import { withAnOldClient } from "./evilServers";
import { startSimulatedTable, type SimulatedTable } from "./simulatedTable";
import { FRAME_MS, type Batching } from "./simulatedTime";
import { startSimulation } from "./simulation";
import { differingEntities, projectRecords } from "./tableState";

/** The two small checks: each plays one scene against an adapter, and returns what's wrong. */
type Adapter = (options: SyncTableOptions) => SyncTable;

async function scene(adapter: Adapter, batching: Batching, play: (table: SimulatedTable) => string[]): Promise<string[]> {
  const sim = startSimulation({ seed: 0, batching });
  const table = startSimulatedTable(sim, { adapter });
  try {
    for (const n of ["ann", "bo"]) table.join(n);
    table.quiesce();
    await table.serverWrite([{ op: "put", slot: 0, variant: 1 }, { op: "put", slot: 2, variant: 2 }]);
    table.quiesce();
    return play(table);
  } finally {
    table.end();
    sim.end();
  }
}

/** The table a client shows, once it says it has one, against the server's. */
const shownWrong = (table: SimulatedTable, name: string) => differingEntities(projectRecords(table.syncTable.records()), projectRecords(table.client(name).documentRecords()));

/** Objective 1: the first table a joining or reloading tab shows is the server's. */
export const checkJoin = (adapter: Adapter, batching: Batching) =>
  scene(adapter, batching, (table) => {
    const wrong: string[] = [];
    const firstLook = (name: string, how: string) => {
      const { sync } = table.client(name);
      for (let i = 0; i < 200 && !(table.client(name).isLoaded() && sync.isConnectedToRoom); i++) table.advance(FRAME_MS);
      if (!sync.isConnectedToRoom) wrong.push(`${name} ${how} and never gets a table`);
      const missing = shownWrong(table, name);
      if (missing.length) wrong.push(`${name} ${how}, and the first table shown is wrong about ${missing.join(", ")}`);
    };
    table.join("cy");
    table.network.setLatency("cy", 40);
    firstLook("cy", "joins");
    table.quiesce();
    table.reload("bo");
    firstLook("bo", "reloads");
    return wrong;
  });

/** Objective 7: an out-of-date client is told so, and nothing it does reaches the table. */
export const checkRefusal = (adapter: Adapter, batching: Batching) =>
  scene(withAnOldClient(adapter, 3), batching, (table) => {
    const wrong: string[] = [];
    const before = projectRecords(table.syncTable.records());
    table.join("cy");
    table.edit("cy", [{ op: "put", slot: 3, variant: 5 }]);
    table.quiesce();
    table.edit("cy", [{ op: "remove", slot: 0 }]);
    table.quiesce();
    if (!table.rejected().some((r) => r.startsWith("cy: ") && r.includes("CLIENT_TOO_OLD"))) wrong.push("the out-of-date client isn't told to reload");
    const touched = differingEntities(before, projectRecords(table.syncTable.records()));
    if (touched.length) wrong.push(`the out-of-date client changed ${touched.join(", ")}`);
    if (table.divergence().length || table.stranded().length) wrong.push("the other players don't have the table");
    return wrong;
  });
