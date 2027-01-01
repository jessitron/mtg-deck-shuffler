import { describe, test, expect } from "@jest/globals";
import { FakeSpineEventsAdapter } from "../../../src/port-spine/events/FakeSpineEventsAdapter.js";
import { FakeSpineStreamGateway } from "../../../src/port-spine/events/FakeSpineStreamGateway.js";
import { MissedEvents, TableEventListener } from "../../../src/port-spine/events/types.js";
import { createFakeSpineTable, waitUntil } from "./FakeSpineTable.js";

/** For tests where nothing is missed: being asked to catch up is a failure. */
function liveOnly(applyEvent: TableEventListener["applyEvent"]): TableEventListener {
  return {
    applyEvent,
    catchUp: () => {
      throw new Error("nothing was missed");
    },
  };
}

/**
 * Unit-level reconnect orchestration tests, driven through the port's `followTable` over a
 * `FakeSpineStreamGateway` — no socket, no HTTP, no fake server.
 * `gameSubscriptionRegistry.test.ts` covers the same adapter wired up through the registry +
 * dispatch + Look At zone application; these tests are scoped to the adapter's own
 * subscription behaviour: does it reconnect, and with the right `lastEventId`.
 */
describe("SpineEventsPort.followTable reconnect orchestration", () => {
  test("start → connect → receive events → local stop: a clean stop opens no further connection", async () => {
    const stream = new FakeSpineStreamGateway();
    const applied: unknown[] = [];
    const subscription = new FakeSpineEventsAdapter(stream).followTable("table-1", liveOnly((event) => {
      applied.push(event);
      return { applied: true };
    }), 0);

    stream.catchUp();
    stream.emitFrame({ seq: 1, name: "card.returned" });
    await waitUntil(() => applied.length === 1);
    expect(applied).toEqual([{ seq: 1, name: "card.returned" }]);

    subscription.stop();
    await new Promise((r) => setTimeout(r, 300)); // give a would-be reconnect time to land

    expect(stream.openCalls).toHaveLength(1); // no reconnect after a local stop
  });

  test("connect → mid-stream drop → reconnects with lastEventId set to the highest applied seq", async () => {
    const stream = new FakeSpineStreamGateway();
    const subscription = new FakeSpineEventsAdapter(stream).followTable("table-1", liveOnly(() => ({ applied: true })), 0);

    stream.catchUp();
    expect(stream.lastOpenLastEventId()).toBe(0); // nothing applied yet: everything from the start of the log
    stream.emitFrame({ seq: 1 });

    stream.dropConnection();
    await waitUntil(() => stream.openCalls.length === 2);

    expect(stream.lastOpenLastEventId()).toBe(1);

    subscription.stop();
  });

  test("an event the caller could not apply does not advance the cursor — the reconnect asks for it again", async () => {
    const stream = new FakeSpineStreamGateway();
    const subscription = new FakeSpineEventsAdapter(stream).followTable("table-1", liveOnly(() => ({ applied: false })), 0);

    stream.catchUp();
    stream.emitFrame({ seq: 7 });

    stream.dropConnection();
    await waitUntil(() => stream.openCalls.length === 2);

    expect(stream.lastOpenLastEventId()).toBe(0);

    subscription.stop();
  });

  test("frames delivered back-to-back are applied strictly in arrival order, even when a later frame's handler resolves faster", async () => {
    const stream = new FakeSpineStreamGateway();
    const appliedOrder: number[] = [];
    const subscription = new FakeSpineEventsAdapter(stream).followTable("table-1", liveOnly(async (event) => {
      const { seq, delayMs } = event as { seq: number; delayMs: number };
      await new Promise((r) => setTimeout(r, delayMs));
      appliedOrder.push(seq);
      return { applied: true };
    }), 0);

    stream.catchUp();
    // Emitted in order 1, 2, 3 — but frame 1's handler is the slowest, so a fire-and-forget
    // dispatcher would let 3 (and maybe 2) finish first if it didn't chain them.
    stream.emitFrame({ seq: 1, delayMs: 30 });
    stream.emitFrame({ seq: 2, delayMs: 15 });
    stream.emitFrame({ seq: 3, delayMs: 0 });

    await waitUntil(() => appliedOrder.length === 3);
    expect(appliedOrder).toEqual([1, 2, 3]);

    subscription.stop();
  });

  test("a clean stream end (not a drop) also reconnects, carrying the applied seq forward", async () => {
    const stream = new FakeSpineStreamGateway();
    const subscription = new FakeSpineEventsAdapter(stream).followTable("table-1", liveOnly(() => ({ applied: true })), 0);

    stream.catchUp();
    stream.emitFrame({ seq: 5 });

    stream.endStream();
    await waitUntil(() => stream.openCalls.length === 2);

    expect(stream.lastOpenLastEventId()).toBe(5);

    subscription.stop();
  });

  test("a subscription resumed from the game's own log asks the table to start after what it already applied", async () => {
    const stream = new FakeSpineStreamGateway();
    const subscription = new FakeSpineEventsAdapter(stream).followTable("table-1", liveOnly(() => ({ applied: true })), 12);

    stream.catchUp();
    expect(stream.lastOpenLastEventId()).toBe(12);

    subscription.stop();
  });

  describe("a live event that fails", () => {
    function failsOn(badSeq: number, failures: number) {
      const live: number[] = [];
      const missed: number[][] = [];
      let failuresLeft = failures;
      const attempt = (seqs: number[]) => ({ applied: !(seqs.includes(badSeq) && failuresLeft-- > 0) });
      const seqOf = (event: unknown) => (event as { seq: number }).seq;
      const listener: TableEventListener = {
        applyEvent: (event) => {
          live.push(seqOf(event));
          return attempt([seqOf(event)]);
        },
        catchUp: ({ events }) => {
          missed.push(events.map(seqOf));
          return attempt(events.map(seqOf));
        },
      };
      return { live, missed, listener };
    }

    test("is delivered again with everything after it, and no later event slips past it", async () => {
      const table = createFakeSpineTable();
      const { live, missed, listener } = failsOn(2, 1);
      const subscription = new FakeSpineEventsAdapter(table).followTable("table-1", listener, 0);

      table.publish({ name: "one" });
      table.publish({ name: "two" });
      table.publish({ name: "three" });
      await waitUntil(() => missed.length === 1);
      expect(live).toEqual([1, 2]);
      expect(missed).toEqual([[2, 3]]);
      expect(table.lastEventIdsSeen()).toEqual([0, 1]);
      expect(table.connectionCount()).toBe(1);

      table.publish({ name: "four" });
      await waitUntil(() => live.length === 3);
      expect(live).toEqual([1, 2, 4]);
      subscription.stop();
    });

    test("backs off while it keeps failing", async () => {
      const table = createFakeSpineTable();
      const { missed, listener } = failsOn(1, Infinity);
      const subscription = new FakeSpineEventsAdapter(table).followTable("table-1", listener, 0);

      table.publish({ name: "one" });
      await waitUntil(() => missed.length === 2);
      await new Promise((r) => setTimeout(r, 700));
      expect(table.connectionsAcceptedCount()).toBe(3);
      subscription.stop();
    });

    test("leads to one reconnect, not two, when its connection drops meanwhile", async () => {
      const stream = new FakeSpineStreamGateway();
      const subscription = new FakeSpineEventsAdapter(stream).followTable(
        "table-1",
        liveOnly(async () => {
          await new Promise((r) => setTimeout(r, 50));
          return { applied: false };
        }),
        0
      );

      stream.catchUp();
      stream.emitFrame({ seq: 1 });
      await new Promise((r) => setTimeout(r, 10));
      stream.dropConnection();
      await new Promise((r) => setTimeout(r, 700));
      expect(stream.openCalls).toHaveLength(2);
      subscription.stop();
    });

    test("doesn't reconnect a subscription that was stopped meanwhile", async () => {
      const table = createFakeSpineTable();
      let answer = (_: { applied: boolean }): void => {};
      const subscription = new FakeSpineEventsAdapter(table).followTable("table-1", liveOnly(() => new Promise((resolve) => (answer = resolve))), 0);

      table.publish({ name: "one" });
      await new Promise((r) => setTimeout(r, 10));
      subscription.stop();
      answer({ applied: false });
      await new Promise((r) => setTimeout(r, 400));
      expect(table.connectionsAcceptedCount()).toBe(1);
    });
  });

  describe("catching up", () => {
    function recordingListener(catchUpAnswers: boolean[] = []) {
      const missed: MissedEvents[] = [];
      const live: unknown[] = [];
      const listener: TableEventListener = {
        catchUp: (m) => {
          missed.push(m);
          return { applied: catchUpAnswers.shift() ?? true };
        },
        applyEvent: (event) => {
          live.push(event);
          return { applied: true };
        },
      };
      return { missed, live, listener };
    }

    test("what was missed arrives together, before what comes next", async () => {
      const stream = new FakeSpineStreamGateway();
      const { missed, live, listener } = recordingListener();
      const subscription = new FakeSpineEventsAdapter(stream).followTable("table-1", listener, 0);

      stream.emitFrame({ seq: 1 });
      stream.emitFrame({ seq: 2 });
      await new Promise((r) => setTimeout(r, 10));
      expect(missed).toEqual([]);

      stream.catchUp();
      stream.emitFrame({ seq: 3 });
      await waitUntil(() => live.length === 1);

      expect(missed).toEqual([{ events: [{ seq: 1 }, { seq: 2 }], appliedThrough: 0, sinceTheTableBegan: true }]);
      expect(live).toEqual([{ seq: 3 }]);

      stream.dropConnection();
      await waitUntil(() => stream.openCalls.length === 2);
      expect(stream.lastOpenLastEventId()).toBe(3);
      subscription.stop();
    });

    test("a replay that breaks before its end delivers nothing and is asked for again", async () => {
      const stream = new FakeSpineStreamGateway();
      const { missed, listener } = recordingListener();
      const subscription = new FakeSpineEventsAdapter(stream).followTable("table-1", listener, 4);

      stream.emitFrame({ seq: 5 });
      stream.dropConnection();
      await waitUntil(() => stream.openCalls.length === 2);
      expect(stream.lastOpenLastEventId()).toBe(4);
      expect(missed).toEqual([]);

      stream.emitFrame({ seq: 5 });
      stream.emitFrame({ seq: 6 });
      stream.catchUp();
      await waitUntil(() => missed.length === 1);
      expect(missed).toEqual([{ events: [{ seq: 5 }, { seq: 6 }], appliedThrough: 4, sinceTheTableBegan: false }]);
      subscription.stop();
    });

    test("a catch-up that fails is delivered again, and no later event slips past it", async () => {
      const stream = new FakeSpineStreamGateway();
      const { missed, live, listener } = recordingListener([false, true]);
      const subscription = new FakeSpineEventsAdapter(stream).followTable("table-1", listener, 0);

      stream.emitFrame({ seq: 1 });
      stream.catchUp();
      stream.emitFrame({ seq: 2 });
      await waitUntil(() => stream.openCalls.length === 2);
      expect(stream.lastOpenLastEventId()).toBe(0);
      expect(live).toEqual([]);

      stream.emitFrame({ seq: 1 });
      stream.emitFrame({ seq: 2 });
      stream.catchUp();
      await waitUntil(() => missed.length === 2);
      expect(missed[1].events).toEqual([{ seq: 1 }, { seq: 2 }]);
      await new Promise((r) => setTimeout(r, 600));
      expect(stream.openCalls).toHaveLength(2);
      subscription.stop();
    });

    test("a connection that drops while its catch-up is failing leads to one reconnect, not two", async () => {
      const stream = new FakeSpineStreamGateway();
      let calls = 0;
      const listener: TableEventListener = {
        catchUp: async () => {
          await new Promise((r) => setTimeout(r, 50));
          return { applied: ++calls > 1 };
        },
        applyEvent: () => ({ applied: true }),
      };
      const subscription = new FakeSpineEventsAdapter(stream).followTable("table-1", listener, 0);

      stream.emitFrame({ seq: 1 });
      stream.catchUp();
      stream.dropConnection();
      await new Promise((r) => setTimeout(r, 700));
      expect(stream.openCalls).toHaveLength(2);
      subscription.stop();
    });

    test("a replay that keeps breaking backs off", async () => {
      const stream = new FakeSpineStreamGateway();
      const { listener } = recordingListener();
      const subscription = new FakeSpineEventsAdapter(stream).followTable("table-1", listener, 0);

      stream.emitFrame({ seq: 1 });
      stream.dropConnection();
      await waitUntil(() => stream.openCalls.length === 2);
      stream.emitFrame({ seq: 1 });
      stream.dropConnection();
      await new Promise((r) => setTimeout(r, 400));
      expect(stream.openCalls).toHaveLength(2);
      await waitUntil(() => stream.openCalls.length === 3);
      subscription.stop();
    });
  });
});
