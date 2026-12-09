import type { TLPersistentClientSocket, TLSocketStatusChangeEvent, WebSocketMinimal } from "@tldraw/sync-core";
import type { SyncTable } from "../../src/server/syncTable";

export type Direction = "client→server" | "server→client";

export interface Frame {
  direction: Direction;
  sessionId: string;
  text: string;
}

/**
 * One client's connection to a SyncTable, carried by hand: frames wait in a queue per direction
 * until `deliver` hands them across. The server is reached only through the SyncTable port.
 */
export interface ClientLink {
  readonly sessionId: string;
  readonly clientSocket: TLPersistentClientSocket;
  open(): void;
  /** Hands queued frames across, both directions, until both queues are empty. Returns how many. */
  deliver(): number;
  close(): void;
  restartRequests(): number;
}

export function linkClientToTable(syncTable: SyncTable, sessionId: string, frameLog: Frame[] = []): ClientLink {
  const toServer: string[] = [];
  const toClient: string[] = [];
  const serverListeners: Record<"message" | "close" | "error", Set<(event: any) => void>> = { message: new Set(), close: new Set(), error: new Set() };
  const clientMessageListeners = new Set<(msg: object) => void>();
  const clientStatusListeners = new Set<(ev: TLSocketStatusChangeEvent) => void>();
  let restarts = 0;

  const serverSocket: WebSocketMinimal = {
    readyState: 0,
    send(text) {
      toClient.push(text);
    },
    close() {
      serverSocket.readyState = 3;
      setClientStatus("offline");
    },
    addEventListener(type, listener) {
      serverListeners[type].add(listener);
    },
    removeEventListener(type, listener) {
      serverListeners[type].delete(listener);
    },
  };

  const clientSocket: TLPersistentClientSocket = {
    connectionStatus: "offline",
    sendMessage(msg) {
      if (clientSocket.connectionStatus !== "online") throw new Error(`${sessionId}: send while ${clientSocket.connectionStatus}`);
      toServer.push(JSON.stringify(msg));
    },
    onReceiveMessage(callback) {
      clientMessageListeners.add(callback);
      return () => clientMessageListeners.delete(callback);
    },
    onStatusChange(callback) {
      clientStatusListeners.add(callback);
      return () => clientStatusListeners.delete(callback);
    },
    restart() {
      restarts++;
    },
    close() {
      setClientStatus("offline");
      if (serverSocket.readyState === 1) {
        serverSocket.readyState = 3;
        for (const l of serverListeners.close) l({});
      }
    },
  };

  function setClientStatus(status: "online" | "offline") {
    if (clientSocket.connectionStatus === status) return;
    clientSocket.connectionStatus = status;
    for (const l of clientStatusListeners) l({ status });
  }

  return {
    sessionId,
    clientSocket,
    open() {
      serverSocket.readyState = 1;
      syncTable.connect(sessionId, serverSocket);
      setClientStatus("online");
    },
    deliver() {
      let delivered = 0;
      while (toServer.length || toClient.length) {
        const up = toServer.shift();
        if (up !== undefined) {
          frameLog.push({ direction: "client→server", sessionId, text: up });
          for (const l of serverListeners.message) l({ data: up });
          delivered++;
        }
        const down = toClient.shift();
        if (down !== undefined) {
          frameLog.push({ direction: "server→client", sessionId, text: down });
          const msg = JSON.parse(down);
          for (const l of clientMessageListeners) l(msg);
          delivered++;
        }
      }
      return delivered;
    },
    close() {
      clientSocket.close();
    },
    restartRequests: () => restarts,
  };
}
