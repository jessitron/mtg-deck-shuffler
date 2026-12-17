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
  /**
   * Every connection is its own session, named by the table: a session belongs to one socket and
   * ends with it, so a dead connection can't take or end a live one. Returns the session id.
   */
  connect(socket: WebSocketMinimal): string;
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
  let connections = 0;
  return {
    connect(socket) {
      const sessionId = `session-${++connections}`;
      room.handleSocketConnect({ sessionId, socket });
      // tldraw keeps a closed session ~5 s for a reconnect under the same id; no connection reuses one here.
      socket.addEventListener?.("close", () => room.closeSession(sessionId));
      return sessionId;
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
