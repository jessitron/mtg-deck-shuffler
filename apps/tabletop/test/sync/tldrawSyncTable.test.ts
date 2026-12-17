import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TLSocketRoom } from "@tldraw/sync-core";
import { TLRecord } from "@tldraw/tlschema";
import { tldrawSyncTable } from "../../src/server/syncTable.js";
import { tableSchema } from "../../src/server/tableSchema.js";
import { MinimalSocket } from "./minimalSocket.js";
import { applyServerWrites } from "./serverWrite.js";
import { aCounter, advanceWhilePinging, find, helloFrom, idsOf, openTable, syncTableContract } from "./syncTableContract.js";

syncTableContract("tldraw", tldrawSyncTable);

// How tldraw's adapter behaves where the contract leaves room. A replacement need not match these;
// each is something our callers may be leaning on without knowing.
describe("tldraw adapter quirks", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  describe("writes", () => {
    it("SURPRISE: the transaction runs inside the write() call, but records() can't see it until a microtask later", async () => {
      const { table } = openTable(tldrawSyncTable);
      let ran = false;
      const pending = table.write((tx) => {
        ran = true;
        tx.put(aCounter("c"));
      });
      expect(ran).toBe(true);
      expect(idsOf(table)).not.toContain(aCounter("c").id);
      await pending;
      expect(idsOf(table)).toContain(aCounter("c").id);
    });

    it("SURPRISE: two writes not awaited between them both read the table as it was — the later one's put wins, the earlier one's update is lost", async () => {
      const { table } = openTable(tldrawSyncTable);
      const counter = aCounter("c", "0");
      await applyServerWrites(table, [{ kind: "put", record: counter }]);
      const appendOne = () =>
        table.write((tx) => {
          const r = tx.get(counter.id) as any;
          tx.put({ ...r, props: { ...r.props, text: r.props.text + "1" } });
        });

      await Promise.all([appendOne(), appendOne()]);

      expect(find(table, counter.id).props.text).toBe("01");
    });

    it("SURPRISE: a 'does it exist yet?' guard inside a write doesn't hold across unawaited writes — both see it missing", async () => {
      const { table } = openTable(tldrawSyncTable);
      let puts = 0;
      const ensure = () =>
        table.write((tx) => {
          if (tx.get(aCounter("once").id)) return;
          puts++;
          tx.put(aCounter("once"));
        });
      await Promise.all([ensure(), ensure()]);
      expect(puts).toBe(2);
    });

    it("SURPRISE: getAll inside a transaction lists this transaction's puts first, then the untouched records", async () => {
      const { table } = openTable(tldrawSyncTable);
      let order: string[] = [];
      await table.write((tx) => {
        tx.put(aCounter("new"));
        order = tx.getAll().map((r) => r.typeName);
      });
      expect(order[0]).toBe("shape");
    });

    it("the writer is dead once its transaction returns: using a kept reference throws", async () => {
      const { table } = openTable(tldrawSyncTable);
      let kept: { put(r: TLRecord): void } | undefined;
      await table.write((tx) => {
        kept = tx;
      });
      expect(() => kept!.put(aCounter("late"))).toThrow("closed");
    });

    it("SURPRISE: records() hands out frozen records — mutate one and it throws", () => {
      const { table } = openTable(tldrawSyncTable);
      const page = table.records().find((r) => r.typeName === "page") as any;
      expect(Object.isFrozen(page)).toBe(true);
    });

    it("an invalid record throws at the put, so the rest of the transaction doesn't run", async () => {
      const { table } = openTable(tldrawSyncTable);
      let reachedAfterPut = false;
      await table
        .write((tx) => {
          tx.put({ ...aCounter("bad"), props: { w: 0, h: 40, text: "0" } } as TLRecord);
          reachedAfterPut = true;
        })
        .catch(() => {});
      expect(reachedAfterPut).toBe(false);
    });
  });

  describe("sessions", () => {
    it("SURPRISE: a socket that connects but never says hello is dropped after about ten seconds", () => {
      const { table, removed } = openTable(tldrawSyncTable);
      const silent = new MinimalSocket();
      const session = table.connect(silent);

      vi.advanceTimersByTime(9_000);
      expect(table.activeSessionCount()).toBe(1);

      vi.advanceTimersByTime(4_000);
      expect(removed).toEqual([{ sessionId: session, numSessionsRemaining: 0 }]);
      expect(silent.closeCalls).toBeGreaterThan(0);
    });

    it("SURPRISE: a connected client that sends nothing for twenty seconds is cancelled — clients must ping", () => {
      const { table, removed } = openTable(tldrawSyncTable);
      const quiet = new MinimalSocket();
      const session = table.connect(quiet);
      helloFrom(quiet);

      vi.advanceTimersByTime(19_000);
      expect(quiet.closeCalls).toBe(0);

      vi.advanceTimersByTime(3_000);
      expect(quiet.closeCalls).toBeGreaterThan(0);

      vi.advanceTimersByTime(7_000);
      expect(removed).toEqual([{ sessionId: session, numSessionsRemaining: 0 }]);
    });

    it("a pinging client stays", () => {
      const { table, removed } = openTable(tldrawSyncTable);
      const chatty = new MinimalSocket();
      table.connect(chatty);
      helloFrom(chatty);
      advanceWhilePinging(60_000, chatty);
      expect(removed).toEqual([]);
      expect(table.activeSessionCount()).toBe(1);
    });

    it("the table closes a cancelled session's socket itself", () => {
      const { table } = openTable(tldrawSyncTable);
      const a = new MinimalSocket();
      table.connect(a);
      helloFrom(a);
      a.hangUp();
      expect(a.closeCalls).toBeGreaterThan(0);
    });
  });
});

// tldraw's own session handling, which our adapter steps around by giving every connection its own
// session id. These pin what TLSocketRoom does when a caller reuses one (FINDINGS.md).
describe("TLSocketRoom, on its own, when a session id is reused", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function openRoom() {
    const removed: string[] = [];
    const room = new TLSocketRoom<TLRecord>({ schema: tableSchema, onSessionRemoved: (_room, { sessionId }) => removed.push(sessionId) });
    return { room, removed };
  }

  it("SURPRISE: the old socket's late close cancels the new, live session", () => {
    const { room, removed } = openRoom();
    const oldSocket = new MinimalSocket();
    const newSocket = new MinimalSocket();
    room.handleSocketConnect({ sessionId: "tab", socket: oldSocket });
    helloFrom(oldSocket);
    room.handleSocketConnect({ sessionId: "tab", socket: newSocket });
    helloFrom(newSocket);

    oldSocket.hangUp();
    advanceWhilePinging(15_000, newSocket);

    expect(newSocket.closeCalls).toBeGreaterThan(0);
    expect(removed).toEqual(["tab"]);
  });

  it("replacing a session doesn't close the old socket", () => {
    const { room } = openRoom();
    const oldSocket = new MinimalSocket();
    room.handleSocketConnect({ sessionId: "tab", socket: oldSocket });
    room.handleSocketConnect({ sessionId: "tab", socket: new MinimalSocket() });
    expect(oldSocket.closeCalls).toBe(0);
  });
});
