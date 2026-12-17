import type { TLPersistentClientSocket } from "@tldraw/sync-core";
import type { TLRecord } from "@tldraw/tlschema";
import { isDeepStrictEqual } from "node:util";
import type { TableClient } from "./simulatedTable";
import { entityKeysOf } from "./tableState";

/** `useCardArrivalSpans`' settle window. */
const SETTLE_MS = 300;

export interface TabTelemetryOptions {
  name: string;
  client: TableClient;
  socket: TLPersistentClientSocket;
  note(line: string): void;
  count(what: string): void;
  /** The connect reply overwrote writes this tab had waiting for its next frame, to these entities of the table; `removed` when it removed their records. */
  overwroteWaitingWrites(entities: string[], removed: boolean): void;
}

type Position = { x: number; y: number };

const cardPositions = (records: TLRecord[]) =>
  new Map(records.filter((r: any) => r.typeName === "shape" && r.type === "mtg-card").map((r: any): [string, Position] => [r.id, { x: r.x, y: r.y }]));

const at = (p: Position | undefined) => (p ? `${Math.round(p.x)},${Math.round(p.y)}` : "nowhere");

const waitingWrites = (client: TableClient) =>
  new Set(
    (client.store as unknown as { historyAccumulator: { _history: Array<{ changes: any; source: string }> } }).historyAccumulator._history
      .filter((e) => e.source === "user")
      .flatMap((e) => [...Object.keys(e.changes.added), ...Object.keys(e.changes.updated)])
  );

/**
 * What a tab would tell Honeycomb about cards moving, so a run's trace can be held up against
 * prod's. "card moved by remote change" follows `useCardArrivalSpans`: a remote x/y change on an
 * existing card, settled for 300 ms. A change of connection status re-renders `TablePage`,
 * `useSync` hands back a new object, and the hook's effect cleanup drops every move still
 * settling: so does this.
 *
 * And what no span shows: a connect reply that moves a card in this tab (`didReconnect`
 * rewrites the store in one transaction). The trace marks each one, with whether the
 * remote-change listener saw it; and each one that removes a record while the tab's write to it
 * waits for a frame, or changes it.
 */
export function watchTabTelemetry({ name, client, socket, note, count, overwroteWaitingWrites }: TabTelemetryOptions): () => void {
  const settling = new Map<string, { before: Position; after: Position; timer: ReturnType<typeof setTimeout> }>();

  const unlisten = client.store.listen(
    ({ changes }) => {
      for (const [from, to] of Object.values(changes.updated) as Array<[any, any]>) {
        if (to.typeName !== "shape" || to.type !== "mtg-card") continue;
        if (from.x === to.x && from.y === to.y) continue;
        const existing = settling.get(to.id);
        if (existing) clearTimeout(existing.timer);
        const before = existing?.before ?? { x: from.x, y: from.y };
        const after = { x: to.x, y: to.y };
        const timer = setTimeout(() => {
          settling.delete(to.id);
          count("span: card moved by remote change");
        }, SETTLE_MS);
        settling.set(to.id, { before, after, timer });
      }
    },
    { source: "remote", scope: "document" }
  );

  const unwatchStatus = socket.onStatusChange(() => {
    for (const [id, { before, after, timer }] of settling) {
      clearTimeout(timer);
      count("remote move dropped by a status change");
      note(`  ${name}'s tab: its connection status changes, and no span reports ${id} moving ${at(before)} → ${at(after)}`);
    }
    settling.clear();
  });

  const sync = client.sync as unknown as { didReconnect(event: unknown): void };
  const didReconnect = sync.didReconnect;
  sync.didReconnect = (event: unknown) => {
    const before = cardPositions(client.store.allRecords());
    const waiting = waitingWrites(client);
    const records = client.store.allRecords();
    const was = new Map(records.filter((r) => waiting.has(r.id)).map((r) => [r.id as string, r]));
    didReconnect.call(client.sync, event);
    const removed = [...waiting].filter((id) => !client.store.has(id as never));
    const changed = [...waiting].filter((id) => client.store.has(id as never) && !isDeepStrictEqual(was.get(id), client.store.get(id as never)));
    if (removed.length) {
      count("connect reply removed a record with a write waiting");
      note(`  ${name}'s tab: the connect reply removes ${removed.join(", ")}, while the tab's write to it waits for a frame`);
      overwroteWaitingWrites(entityKeysOf(records, removed), true);
    }
    if (changed.length) overwroteWaitingWrites(entityKeysOf(records, changed), false);
    const after = cardPositions(client.store.allRecords());
    for (const [id, p] of after) {
      const was = before.get(id);
      if (!was || (was.x === p.x && was.y === p.y)) continue;
      const seen = settling.get(id)?.after;
      const heard = seen && seen.x === p.x && seen.y === p.y;
      count(heard ? "connect reply moved a card" : "connect reply moved a card silently");
      note(`  ${name}'s tab: the connect reply moves ${id} ${at(was)} → ${at(p)}${heard ? "" : ", and the remote-change listener doesn't see it"}`);
    }
  };

  return () => {
    unlisten();
    unwatchStatus();
    for (const { timer } of settling.values()) clearTimeout(timer);
    settling.clear();
    sync.didReconnect = didReconnect;
  };
}
