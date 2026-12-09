import { atom } from "@tldraw/state";
import { Store } from "@tldraw/store";
import { TLSyncClient, type TLPersistentClientSocket } from "@tldraw/sync-core";
import type { TLRecord, TLStoreProps } from "@tldraw/tlschema";
import { tableSchema } from "../../src/server/tableSchema";

/** A tldraw sync client with a bare store: no Editor, no React, no DOM. */
export interface HeadlessClient {
  readonly store: Store<TLRecord, TLStoreProps>;
  readonly sync: TLSyncClient<TLRecord, Store<TLRecord, TLStoreProps>>;
  isLoaded(): boolean;
  syncErrors(): string[];
  documentRecords(): TLRecord[];
  close(): void;
}

export function startHeadlessClient(socket: TLPersistentClientSocket): HeadlessClient {
  const store = new Store<TLRecord, TLStoreProps>({
    schema: tableSchema,
    props: { defaultName: "", assets: {} as TLStoreProps["assets"], users: {} as TLStoreProps["users"], onMount() {} },
  });
  let loaded = false;
  const errors: string[] = [];
  const sync = new TLSyncClient<TLRecord, Store<TLRecord, TLStoreProps>>({
    store,
    socket,
    presence: atom<TLRecord | null>("presence", null),
    onLoad() {
      loaded = true;
    },
    onSyncError(reason) {
      errors.push(reason);
    },
  });
  return {
    store,
    sync,
    isLoaded: () => loaded,
    syncErrors: () => [...errors],
    documentRecords: () => store.allRecords().filter((r) => store.scopedTypes.document.has(r.typeName)),
    close() {
      sync.close();
      store.dispose();
    },
  };
}
