import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { logs, SeverityNumber } from "@opentelemetry/api-logs";
import { InMemoryLogRecordExporter, LoggerProvider, SimpleLogRecordProcessor } from "@opentelemetry/sdk-logs";
import { logWhatTheSpineHasNotHeard, sharedTabletopFor } from "../src/server/sharedTabletop/sharedTabletops";
import { PROTOCOL_VERSION } from "../src/shared/sharedTabletop/protocol";
import { arrivingCard } from "./sync/sharedTabletop/simulatedSharedTabletop";
import { MinimalSocket } from "./sync/minimalSocket";
import { slugFor } from "./support/tableSlug";

const exported = new InMemoryLogRecordExporter();
beforeEach(() => {
  vi.stubEnv("SPINE_URL", "http://localhost:1");
  logs.setGlobalLoggerProvider(new LoggerProvider({ processors: [new SimpleLogRecordProcessor({ exporter: exported })] }));
});
afterEach(() => {
  vi.unstubAllEnvs();
  logs.disable();
});

function aTableWithACard(slug: string, owner: string) {
  const table = sharedTabletopFor(slug);
  table.seatJoins({ seatId: owner, seatIndex: 0, playerName: "Ann" });
  const card = { ...arrivingCard("s0c0"), instanceId: randomUUID(), owner };
  table.cardArrives(card);
  return { table, card: card.instanceId };
}

it("a server going down says which tables have events the Spine never heard", () => {
  const [unheard, quiet] = [slugFor("unheard"), slugFor("quiet")];
  aTableWithACard(quiet, "ann-1");
  const { table, card } = aTableWithACard(unheard, "ann-2");
  const socket = new MinimalSocket();
  table.connect(socket);
  socket.say({ type: "hello", protocol: PROTOCOL_VERSION, client: "tab", dial: 1, seatId: "ann-2" });
  for (const n of [1, 2]) socket.say({ type: "act", n, action: { kind: "move card", card, arrival: 1, to: { x: n, y: n }, pointer: { x: n, y: n } } });
  socket.close();

  exported.reset();
  logWhatTheSpineHasNotHeard();

  const said = exported.getFinishedLogRecords();
  expect(said.map((r) => [r.severityNumber, r.attributes])).toEqual([
    [SeverityNumber.ERROR, { "table.name": "unheard", "table.slug": unheard, "sync.kind": "shared-tabletop", error: true, "outbox.depth": 2 }],
  ]);
  expect(said[0].body).toContain("shutting down");
});
