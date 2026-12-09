import { TLSocketRoom, WebSocketMinimal } from "@tldraw/sync-core";
import { TLRecord, TLSchema } from "@tldraw/tlschema";

/** What a server-originated write can do, inside one atomic transaction. */
export interface SyncTableWriter {
  get(id: string): TLRecord | null;
  getAll(): TLRecord[];
  put(record: TLRecord): void;
  delete(id: string): void;
}

/**
 * The port to whatever keeps one table's records in sync across its clients.
 * Clients speak tldraw's sync protocol over the socket.
 */
export interface SyncTable {
  connect(sessionId: string, socket: WebSocketMinimal): void;
  write(transaction: (writer: SyncTableWriter) => void): Promise<void>;
  records(): TLRecord[];
  activeSessionCount(): number;
}

export interface SyncTableOptions {
  schema: TLSchema;
  onSessionRemoved(args: { sessionId: string; numSessionsRemaining: number }): void;
}

export function tldrawSyncTable({ schema, onSessionRemoved }: SyncTableOptions): SyncTable {
  const room = new TLSocketRoom<TLRecord>({
    schema,
    onSessionRemoved(_room, { sessionId, numSessionsRemaining }) {
      onSessionRemoved({ sessionId, numSessionsRemaining });
    },
  });
  return {
    connect(sessionId, socket) {
      room.handleSocketConnect({ sessionId, socket });
    },
    write(transaction) {
      return room.updateStore((store) => transaction(store));
    },
    records() {
      return room.getCurrentSnapshot().documents.map((d) => d.state as TLRecord);
    },
    activeSessionCount() {
      return room.getNumActiveSessions();
    },
  };
}
