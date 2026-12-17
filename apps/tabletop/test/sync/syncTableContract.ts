import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getTlsyncProtocolVersion } from "@tldraw/sync-core";
import { createShapeId, TLRecord } from "@tldraw/tlschema";
import { SyncTable, SyncTableOptions } from "../../src/server/syncTable.js";
import { tableSchema } from "../../src/server/tableSchema.js";
import { MinimalSocket } from "./minimalSocket.js";
import { applyServerWrites } from "./serverWrite.js";

export type SyncTableFactory = (opts: SyncTableOptions) => SyncTable;

/** Long enough for any adapter to notice a hang-up and let the session go. */
export const SESSION_SETTLE_MS = 15_000;

/** Lets time pass while the given clients keep pinging, the way a live TLSyncClient does. */
export function advanceWhilePinging(ms: number, ...sockets: MinimalSocket[]) {
  for (let t = 0; t < ms; t += 1000) {
    for (const s of sockets) if (s.readyState === 1) s.say({ type: "ping" });
    vi.advanceTimersByTime(1000);
  }
}

export function aCounter(name: string, text = "0"): TLRecord {
  return {
    id: createShapeId(name),
    typeName: "shape",
    type: "mtg-counter",
    x: 0,
    y: 0,
    rotation: 0,
    index: "a1",
    parentId: "page:page",
    isLocked: false,
    opacity: 1,
    props: { w: 40, h: 40, text },
    meta: {},
  } as TLRecord;
}

export function helloFrom(socket: MinimalSocket) {
  socket.say({
    type: "connect",
    connectRequestId: "hello",
    lastServerClock: 0,
    protocolVersion: getTlsyncProtocolVersion(),
    schema: tableSchema.serialize(),
  });
}

export type SessionRemoved = { sessionId: string; numSessionsRemaining: number };

export function openTable(factory: SyncTableFactory) {
  const removed: SessionRemoved[] = [];
  const table = factory({ schema: tableSchema, onSessionRemoved: (args) => removed.push(args) });
  return { table, removed };
}

export const idsOf = (table: SyncTable) => table.records().map((r) => r.id);
export const find = (table: SyncTable, id: string) => table.records().find((r) => r.id === id) as any;

/** What every SyncTable adapter must do. Each adapter runs this suite with its own factory. */
export function syncTableContract(adapterName: string, factory: SyncTableFactory) {
  describe(`SyncTable contract: ${adapterName}`, () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    describe("writes and records", () => {
      it("a fresh table already holds one document and one page (tableFurniture finds the page this way)", () => {
        const { table } = openTable(factory);
        expect(table.records().map((r) => r.typeName).sort()).toEqual(["document", "page"]);
      });

      it("a put is in records() once its write resolves", async () => {
        const { table } = openTable(factory);
        const counter = aCounter("c");
        await applyServerWrites(table, [{ kind: "put", record: counter }]);
        expect(find(table, counter.id)).toEqual(counter);
      });

      it("a patch merges top-level fields into the record", async () => {
        const { table } = openTable(factory);
        const counter = aCounter("c");
        await applyServerWrites(table, [{ kind: "put", record: counter }]);
        await applyServerWrites(table, [{ kind: "patch", id: counter.id, changes: { x: 99 } }]);
        expect(find(table, counter.id)).toEqual({ ...counter, x: 99 });
      });

      it("a remove takes the record out of records()", async () => {
        const { table } = openTable(factory);
        const counter = aCounter("c");
        await applyServerWrites(table, [{ kind: "put", record: counter }]);
        await applyServerWrites(table, [{ kind: "remove", id: counter.id }]);
        expect(idsOf(table)).not.toContain(counter.id);
      });

      it("removing an id that isn't there is a quiet no-op", async () => {
        const { table } = openTable(factory);
        const before = table.records();
        await expect(applyServerWrites(table, [{ kind: "remove", id: "shape:nobody" }])).resolves.toBeUndefined();
        expect(table.records()).toEqual(before);
      });

      it("an empty write changes nothing", async () => {
        const { table } = openTable(factory);
        const before = table.records();
        await applyServerWrites(table, []);
        expect(table.records()).toEqual(before);
      });

      it("writes awaited one after another all land", async () => {
        const { table } = openTable(factory);
        await applyServerWrites(table, [{ kind: "put", record: aCounter("a") }]);
        await applyServerWrites(table, [{ kind: "put", record: aCounter("b") }]);
        expect(idsOf(table)).toEqual(expect.arrayContaining([aCounter("a").id, aCounter("b").id]));
      });
    });

    describe("a write is all or nothing", () => {
      it("a throwing transaction rejects the promise rather than throwing, and leaves nothing behind", async () => {
        const { table } = openTable(factory);
        const before = table.records();
        let pending: Promise<void> | undefined;
        expect(() => {
          pending = table.write((tx) => {
            tx.put(aCounter("doomed"));
            tx.delete("page:page");
            throw new Error("boom");
          });
        }).not.toThrow();
        await expect(pending).rejects.toThrow("boom");
        expect(table.records()).toEqual(before);
      });

      it("the table still takes writes after a transaction throws", async () => {
        const { table } = openTable(factory);
        await table.write(() => { throw new Error("boom"); }).catch(() => {});
        await applyServerWrites(table, [{ kind: "put", record: aCounter("after") }]);
        expect(idsOf(table)).toContain(aCounter("after").id);
      });

      it("putting an invalid record fails the whole write, including the valid puts before it", async () => {
        const { table } = openTable(factory);
        const bad = { ...aCounter("bad"), props: { w: 0, h: 40, text: "0" } } as TLRecord;
        await expect(
          applyServerWrites(table, [
            { kind: "put", record: aCounter("good") },
            { kind: "put", record: bad },
          ])
        ).rejects.toThrow();
        expect(idsOf(table)).not.toContain(aCounter("good").id);
      });

      it("putting a record of a type the schema doesn't know fails the write", async () => {
        const { table } = openTable(factory);
        const alien = { id: "alien:1", typeName: "alien" } as unknown as TLRecord;
        await expect(applyServerWrites(table, [{ kind: "put", record: alien }])).rejects.toThrow();
        expect(idsOf(table)).not.toContain("alien:1");
      });

      it("patching a missing record fails the whole write", async () => {
        const { table } = openTable(factory);
        await expect(
          applyServerWrites(table, [
            { kind: "put", record: aCounter("good") },
            { kind: "patch", id: "shape:nobody", changes: { x: 1 } },
          ])
        ).rejects.toThrow("patch of missing record");
        expect(idsOf(table)).not.toContain(aCounter("good").id);
      });
    });

    describe("reads inside a transaction see that transaction's own writes (cardRemoval and tableFurniture rely on this)", () => {
      it("get after put returns the new record", async () => {
        const { table } = openTable(factory);
        const counter = aCounter("c", "7");
        let seen: TLRecord | null = null;
        await table.write((tx) => {
          tx.put(counter);
          seen = tx.get(counter.id);
        });
        expect(seen).toEqual(counter);
      });

      it("get after delete returns null", async () => {
        const { table } = openTable(factory);
        let seen: TLRecord | null | undefined;
        await table.write((tx) => {
          tx.delete("page:page");
          seen = tx.get("page:page");
        });
        expect(seen).toBeNull();
      });

      it("getAll after put includes it, and getAll after delete leaves it out", async () => {
        const { table } = openTable(factory);
        const counter = aCounter("c");
        let afterPut: string[] = [];
        let afterDelete: string[] = [];
        await table.write((tx) => {
          tx.put(counter);
          afterPut = tx.getAll().map((r) => r.id);
          tx.delete(counter.id);
          tx.delete("page:page");
          afterDelete = tx.getAll().map((r) => r.id);
        });
        expect(afterPut).toContain(counter.id);
        expect(afterDelete).not.toContain(counter.id);
        expect(afterDelete).not.toContain("page:page");
        expect(idsOf(table)).not.toContain(counter.id);
      });

      it("a delete then a put of the same id in one transaction leaves the put", async () => {
        const { table } = openTable(factory);
        const counter = aCounter("c");
        await applyServerWrites(table, [{ kind: "put", record: counter }]);
        await applyServerWrites(table, [
          { kind: "remove", id: counter.id },
          { kind: "put", record: { ...counter, x: 5 } as TLRecord },
        ]);
        expect(find(table, counter.id).x).toBe(5);
      });

      it("mutating a record read inside a transaction changes nothing unless it is put", async () => {
        const { table } = openTable(factory);
        const counter = aCounter("c");
        await applyServerWrites(table, [{ kind: "put", record: counter }]);
        await table.write((tx) => {
          const r = tx.get(counter.id) as any;
          r.x = 1234;
        });
        expect(find(table, counter.id).x).toBe(0);
      });
    });

    describe("sessions", () => {
      it("a fresh table has no sessions", () => {
        const { table } = openTable(factory);
        expect(table.activeSessionCount()).toBe(0);
      });

      it("connect counts a session at once, before the client says hello", () => {
        const { table } = openTable(factory);
        table.connect(new MinimalSocket());
        expect(table.activeSessionCount()).toBe(1);
        table.connect(new MinimalSocket());
        expect(table.activeSessionCount()).toBe(2);
      });

      it("every connection is its own session, with its own id", () => {
        const { table } = openTable(factory);
        const first = table.connect(new MinimalSocket());
        const second = table.connect(new MinimalSocket());
        expect(first).not.toEqual(second);
      });

      it("a session ends when its connection closes", () => {
        const { table, removed } = openTable(factory);
        const a = new MinimalSocket();
        const aSession = table.connect(a);
        helloFrom(a);
        a.hangUp();
        expect(table.activeSessionCount()).toBe(0);
        expect(removed).toEqual([{ sessionId: aSession, numSessionsRemaining: 0 }]);
      });

      it("an earlier connection's late close leaves a later connection's session alone", () => {
        const { table, removed } = openTable(factory);
        const earlier = new MinimalSocket();
        const later = new MinimalSocket();
        const earlierSession = table.connect(earlier);
        helloFrom(earlier);
        table.connect(later);
        helloFrom(later);

        earlier.hangUp();
        advanceWhilePinging(SESSION_SETTLE_MS, later);

        expect(later.closeCalls).toBe(0);
        expect(removed).toEqual([{ sessionId: earlierSession, numSessionsRemaining: 1 }]);
        expect(table.activeSessionCount()).toBe(1);
      });

      it("after a client hangs up, its session goes away and onSessionRemoved fires once, with the count left", () => {
        const { table, removed } = openTable(factory);
        const a = new MinimalSocket();
        const b = new MinimalSocket();
        const aSession = table.connect(a);
        table.connect(b);
        helloFrom(a);
        helloFrom(b);

        a.hangUp();
        advanceWhilePinging(SESSION_SETTLE_MS, b);

        expect(removed).toEqual([{ sessionId: aSession, numSessionsRemaining: 1 }]);
        expect(table.activeSessionCount()).toBe(1);
      });

      it("the last session leaving reports zero remaining", () => {
        const { table, removed } = openTable(factory);
        const a = new MinimalSocket();
        const aSession = table.connect(a);
        helloFrom(a);
        a.hangUp();
        vi.advanceTimersByTime(SESSION_SETTLE_MS);
        expect(removed).toEqual([{ sessionId: aSession, numSessionsRemaining: 0 }]);
        expect(table.activeSessionCount()).toBe(0);
      });

      it("records survive every session leaving", async () => {
        const { table } = openTable(factory);
        const a = new MinimalSocket();
        table.connect(a);
        helloFrom(a);
        await applyServerWrites(table, [{ kind: "put", record: aCounter("c") }]);
        a.hangUp();
        vi.advanceTimersByTime(SESSION_SETTLE_MS);
        expect(idsOf(table)).toContain(aCounter("c").id);
      });
    });
  });
}
