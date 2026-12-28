import type { Store } from "@tldraw/store";
import type { TLRecord } from "@tldraw/tlschema";
import type { TabView, WatchedTab } from "./syncInvariants";
import { projectRecords } from "./tableState";

/** What the invariants need to know of a tldraw tab, read from its store and its wire. */
type TldrawStore = Store<TLRecord, any>;

/** Whether a frame from the server changes the table: a patch, a rebase, or a connect reply that carries changes. Presence isn't the table. */
export function isTldrawNews(text: string): boolean {
  const msg = JSON.parse(text) as { type: string; diff?: object; data?: Array<{ type: string; diff?: object; action?: unknown }> };
  const changesTable = (diff: object | undefined) => !!diff && Object.keys(diff).some((id) => !id.startsWith("instance_presence:"));
  if (msg.type === "connect") return changesTable(msg.diff);
  const events = msg.type === "data" ? msg.data! : [msg as { type: string; diff?: object; action?: unknown }];
  return events.some((e) => {
    if (e.type === "patch") return changesTable(e.diff);
    return e.type === "push_result" && typeof e.action === "object" && changesTable((e.action as { rebaseWithDiff?: object }).rebaseWithDiff);
  });
}

const isDocument = (store: TldrawStore, r: TLRecord) => store.scopedTypes.document.has(r.typeName);

type Changes = { added: object; updated: Record<string, [TLRecord, TLRecord]>; removed: object };

export function watchedStore(store: TldrawStore): Pick<WatchedTab, "view" | "cursors" | "onUserWrite"> {
  return {
    view(): TabView {
      const records = store.allRecords().filter((r) => isDocument(store, r));
      return { pieces: records, table: () => projectRecords(records) };
    },
    cursors: () =>
      store
        .allRecords()
        .filter((r) => r.typeName === "instance_presence")
        .map((r) => (r as any).userName as string),
    onUserWrite: (wrote) =>
      (store as any).addHistoryInterceptor((entry: { changes: Changes }, source: string) => {
        if (source !== "user") return;
        const { added, updated, removed } = entry.changes;
        const records = [...Object.values(added), ...Object.values(updated).map(([, after]) => after), ...Object.values(removed)] as TLRecord[];
        if (records.some((r) => isDocument(store, r))) wrote();
      }),
  };
}
