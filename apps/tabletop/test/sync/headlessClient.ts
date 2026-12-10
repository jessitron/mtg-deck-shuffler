import { atom } from "@tldraw/state";
import { Store } from "@tldraw/store";
import { TLSyncClient, type TLPersistentClientSocket, type TLPresenceMode } from "@tldraw/sync-core";
import type { TLRecord, TLStoreProps } from "@tldraw/tlschema";
import { tableSchema } from "../../src/server/tableSchema";

/** A tldraw sync client with a bare store: no Editor, no React, no DOM. */
export interface HeadlessClient {
  readonly kind: "headless";
  readonly store: Store<TLRecord, TLStoreProps>;
  readonly sync: TLSyncClient<TLRecord, Store<TLRecord, TLStoreProps>>;
  isLoaded(): boolean;
  syncErrors(): string[];
  documentRecords(): TLRecord[];
  /** What this client tells the others about itself: cursor, selection. */
  setPresence(presence: TLRecord | null): void;
  close(): void;
}

export function startHeadlessClient(socket: TLPersistentClientSocket): HeadlessClient {
  const store = new Store<TLRecord, TLStoreProps>({
    schema: tableSchema,
    props: { defaultName: "", assets: {} as TLStoreProps["assets"], users: {} as TLStoreProps["users"], onMount() {} },
  });
  let loaded = false;
  const errors: string[] = [];
  const presence = atom<TLRecord | null>("presence", null);
  const sync = new TLSyncClient<TLRecord, Store<TLRecord, TLStoreProps>>({
    store,
    socket,
    presence,
    presenceMode: atom<TLPresenceMode>("presenceMode", "full"),
    onLoad() {
      loaded = true;
    },
    onSyncError(reason) {
      errors.push(reason);
    },
  });
  return {
    kind: "headless",
    store,
    sync,
    isLoaded: () => loaded,
    syncErrors: () => [...errors],
    documentRecords: () => store.allRecords().filter((r) => store.scopedTypes.document.has(r.typeName)),
    setPresence: (record) => presence.set(record),
    close() {
      sync.close();
      store.dispose();
    },
  };
}
