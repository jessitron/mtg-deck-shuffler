import { isDeepStrictEqual } from "node:util";
import { describe, expect, it } from "vitest";
import type { TLRecord } from "@tldraw/tlschema";
import { tldrawSyncTable } from "../../src/server/syncTable";
import { tableSchema } from "../../src/server/tableSchema";
import { cardShapeId } from "../../src/shared/mtgCardShape";
import { card } from "./cards";
import { linkClientToTable, type Frame } from "./clientLink";
import { startHeadlessClient } from "./headlessClient";
import { applyServerWrites } from "./serverWrite";
import type { Batching } from "./simulatedTime";
import { startSimulation, type Simulation } from "./simulation";

const byId = (records: TLRecord[]) => Object.fromEntries(records.map((r) => [r.id, r]));

interface Played {
  frames: Frame[];
  startedAt: number;
  draws: { random: number; ids: number };
  converged: boolean;
}

/** Two clients put and move cards around a server write, for long enough that pings go by. */
async function twoPlayersAndAServerWrite(sim: Simulation): Promise<Played> {
  const frames: Frame[] = [];
  const table = tldrawSyncTable({ schema: tableSchema, onSessionRemoved() {} });
  const linkA = linkClientToTable(table, "session-a", frames);
  const linkB = linkClientToTable(table, "session-b", frames);
  sim.time.afterEachStep(() => {
    linkA.deliver();
    linkB.deliver();
  });
  const a = startHeadlessClient(linkA.clientSocket);
  const b = startHeadlessClient(linkB.clientSocket);
  linkA.open();
  linkB.open();
  sim.time.advance(100);

  const pageId = a.documentRecords().find((r) => r.typeName === "page")!.id;
  const [cardA, cardB, cardS] = ["a", "b", "s"].map((i) => cardShapeId(`instance-${i}`));

  a.store.put([card(pageId, 100, "instance-a")]);
  b.store.put([card(pageId, 300, "instance-b")]);
  for (const x of [110, 120, 130, 140]) {
    a.store.update(cardA, (r) => ({ ...r, x }));
    b.store.update(cardB, (r) => ({ ...r, x: x + 200 }));
    sim.time.advance(10);
  }
  sim.time.advance(200);

  await applyServerWrites(table, [
    { kind: "patch", id: cardA, changes: { x: 400, y: 500 } },
    { kind: "put", record: card(pageId, 600, "instance-s") },
  ]);
  sim.time.advance(50);

  b.store.update(cardA, (r) => ({ ...r, x: 450 }));
  a.store.update(cardS, (r) => ({ ...r, y: 250 }));
  a.store.update(cardB, (r) => ({ ...r, y: 300 }));
  sim.time.advance(12_000);

  const server = byId(table.records());
  const converged =
    isDeepStrictEqual(byId(a.documentRecords()), server) &&
    isDeepStrictEqual(byId(b.documentRecords()), server) &&
    a.syncErrors().length + b.syncErrors().length + linkA.restartRequests() + linkB.restartRequests() === 0;
  a.close();
  b.close();
  return { frames, startedAt: sim.startedAt, draws: sim.draws(), converged };
}

async function play(seed: number, batching: Batching): Promise<Played> {
  const sim = startSimulation({ seed, batching });
  try {
    return await twoPlayersAndAServerWrite(sim);
  } finally {
    sim.end();
  }
}

function firstDivergence(left: Frame[], right: Frame[]) {
  const n = Math.max(left.length, right.length);
  for (let i = 0; i < n; i++) {
    if (JSON.stringify(left[i]) !== JSON.stringify(right[i])) return { index: i, left: left[i], right: right[i] };
  }
  return undefined;
}

const typeOf = (f: Frame) => (JSON.parse(f.text) as { type: string }).type;

describe.each<Batching>(["browser", "test"])("tldraw vs itself, %s batching", (batching) => {
  it("replays every frame on one seed", async () => {
    const first = await play(42, batching);
    const second = await play(42, batching);

    expect(first.converged).toBe(true);
    expect(second.startedAt).toBeGreaterThan(first.startedAt);
    expect(new Set(first.frames.map(typeOf))).toEqual(new Set(["connect", "push", "data", "ping", "pong"]));
    expect(firstDivergence(first.frames, second.frames)).toBeUndefined();
  });

  it("changes the frames when the seed changes", async () => {
    const first = await play(42, batching);
    const other = await play(43, batching);

    expect(firstDivergence(first.frames, other.frames)).toBeDefined();
  });
});
