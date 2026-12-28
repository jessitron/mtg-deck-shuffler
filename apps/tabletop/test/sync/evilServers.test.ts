import { describe, expect, it } from "vitest";
import { tldrawSyncTable, type SyncTable, type SyncTableOptions } from "../../src/server/syncTable";
import {
  appliesStaleActions,
  dropsActionsSilently,
  echoesActionsAsNews,
  keepsItsOwnActionsQuiet,
  keepsPresenceOfTheGone,
  letsOldClientsIn,
  resendsAStaleTable,
  showsAnEmptyTableFirst,
  talksToADeadConnection,
} from "./evilServers";
import { checkGeneratedRuns } from "./generatedRuns";
import { checkJoin, checkRefusal } from "./joinAndRefusal";
import type { Batching } from "./simulatedTime";
import { PLAYERS, tableCommands } from "./tableCommands";

/** Plenty for each of these; the first failure ends the search. */
const RUNS = 400;

/** What generated play says is wrong with an adapter: the shrunk failure, or undefined if it passes. */
async function failureOf(adapter: (options: SyncTableOptions) => SyncTable): Promise<string | undefined> {
  try {
    await checkGeneratedRuns({
      label: "evil server",
      batching: "browser",
      commands: tableCommands,
      runs: RUNS,
      tableOptions: { adapter, maxMessageChars: undefined },
      async setUp(table) {
        for (const n of PLAYERS) table.join(n);
        table.quiesce();
      },
    });
    return undefined;
  } catch (error) {
    return String((error as Error).cause ?? error);
  }
}

describe("the harness catches a server that", () => {
  it.each([
    ["drops actions silently", dropsActionsSilently, /O2 after|O1/],
    ["applies stale actions", appliesStaleActions, /O2 after|O1/],
    ["keeps its own actions quiet", keepsItsOwnActionsQuiet, /O1/],
    ["resends a stale table on reconnect", resendsAStaleTable, /O1|presence/],
    ["talks to a dead connection", talksToADeadConnection, /O1|O5|offline|quiesced/],
    ["keeps presence of the gone", keepsPresenceOfTheGone, /presence/],
    ["echoes a player's own action as news", echoesActionsAsNews, /flicker|O1/],
  ])("%s", async (evil, adapter, caughtBy) => {
    const failure = await failureOf(adapter);
    if (process.env.SYNC_STATS) process.stderr.write(`[${evil}] ${failure}\n`);
    expect(failure).toMatch(caughtBy);
  }, 300_000);

  it("shows a joining client an empty table first", async () => {
    expect(await checkJoin(showsAnEmptyTableFirst, "browser")).toEqual([expect.stringContaining("cy joins, and the first table shown is wrong"), expect.stringContaining("bo reloads")]);
  });

  it("lets an out-of-date client in", async () => {
    expect(await checkRefusal(letsOldClientsIn, "browser")).toEqual(["the out-of-date client isn't told to reload", "the out-of-date client changed card slot-0, shape shape:slot-3"]);
  });
});

describe.each<Batching>(["browser", "test"])("tldraw, %s batching", (batching) => {
  it("shows a joining or reloading tab the server's table first", async () => expect(await checkJoin(tldrawSyncTable, batching)).toEqual([]));
  it("refuses an out-of-date client, and the table is untouched", async () => expect(await checkRefusal(tldrawSyncTable, batching)).toEqual([]));
});
