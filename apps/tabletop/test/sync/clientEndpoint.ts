import { chunk, TLSyncErrorCloseEventCode, type TLPersistentClientSocket, type TLSocketStatusChangeEvent } from "@tldraw/sync-core";
import type { ClientNetwork, Connection } from "./network";

/** The browser's reconnect delay, as tldraw's ReconnectManager sets it while the tab is active. */
const RECONNECT_MIN_MS = 500;
const RECONNECT_MAX_MS = 2000;

/**
 * One client's socket, behaving like tldraw's ClientWebSocketAdapter over a network, simulated or real:
 * it chunks what it sends, goes offline when the connection closes, and redials after a delay
 * under its tab id. `restart()` hangs up and redials, as the adapter's does.
 */
export interface ClientEndpoint {
  readonly name: string;
  readonly socket: TLPersistentClientSocket;
  /** What it sends as `?sessionId=`: tldraw's tab id, kept across reconnects and reloads. */
  tabId(): string;
  /** The connection this endpoint is on now, if any. */
  connectionId(): number | undefined;
  /** The user's network goes away: hang up now (the close reaches the server `lateBy` ms late), and don't redial until `comeBack`. */
  goAway(lateBy?: number): void;
  /** Redial now, under the same tab id or a new one. */
  comeBack(tabId?: string): void;
  isAway(): boolean;
  /** How many connections this endpoint has dialed. */
  dials(): number;
  /** A redial is scheduled or a dial hasn't opened yet. */
  isReconnecting(): boolean;
  /** The server rejected this client for good (close code 4099). */
  isRejected(): boolean;
  /** The app tears the client down. */
  dispose(): void;
}

export interface EndpointOptions {
  name: string;
  tabId: string;
  network: ClientNetwork;
  random: () => number;
  /** The browser's chunk size; smaller makes chunking easy to reach. */
  maxMessageChars?: number;
}

export function startClientEndpoint({ name, tabId, network, random, maxMessageChars }: EndpointOptions): ClientEndpoint {
  let currentTabId = tabId;
  let connection: Connection | null = null;
  let opened = false;
  let away = false;
  let rejected = false;
  let disposed = false;
  let redial: ReturnType<typeof setTimeout> | null = null;
  let dials = 0;
  const messageListeners = new Set<(msg: any) => void>();
  const statusListeners = new Set<(ev: TLSocketStatusChangeEvent) => void>();

  function setStatus(ev: TLSocketStatusChangeEvent) {
    if (socket.connectionStatus === ev.status) return;
    if (ev.status === "error" && socket.connectionStatus === "offline") return;
    socket.connectionStatus = ev.status;
    for (const l of [...statusListeners]) l(ev);
  }

  function dial() {
    redial = null;
    if (away || disposed || rejected) return;
    opened = false;
    dials++;
    const mine: Connection = network.dial(name, currentTabId, {
      opened() {
        if (connection !== mine) return;
        opened = true;
        setStatus({ status: "online" });
      },
      received(text) {
        if (connection !== mine) return;
        const msg = JSON.parse(text);
        for (const l of [...messageListeners]) l(msg);
      },
      closed(code, reason) {
        if (connection !== mine) return;
        connection = null;
        if (code === TLSyncErrorCloseEventCode) {
          rejected = true;
          setStatus({ status: "error", reason: reason ?? "UNKNOWN_ERROR" });
        } else {
          setStatus({ status: "offline" });
          scheduleRedial();
        }
      },
    });
    connection = mine;
  }

  function scheduleRedial() {
    if (redial || away || disposed || rejected) return;
    redial = setTimeout(dial, RECONNECT_MIN_MS + Math.floor(random() * (RECONNECT_MAX_MS - RECONNECT_MIN_MS)));
  }

  function hangUp(lateBy = 0) {
    const c = connection;
    connection = null;
    opened = false;
    c?.hangUp(lateBy);
    setStatus({ status: "offline" });
  }

  const socket: TLPersistentClientSocket = {
    connectionStatus: "offline",
    sendMessage(msg) {
      if (!connection || socket.connectionStatus !== "online") return;
      for (const part of chunk(JSON.stringify(msg), maxMessageChars)) connection.send(part);
    },
    onReceiveMessage(cb) {
      messageListeners.add(cb);
      return () => messageListeners.delete(cb);
    },
    onStatusChange(cb) {
      statusListeners.add(cb);
      return () => statusListeners.delete(cb);
    },
    restart() {
      hangUp();
      scheduleRedial();
    },
    close() {
      disposed = true;
      if (redial) clearTimeout(redial);
      redial = null;
      hangUp();
    },
  };

  dial();

  return {
    name,
    socket,
    tabId: () => currentTabId,
    connectionId: () => connection?.id,
    goAway(lateBy = 0) {
      away = true;
      if (redial) clearTimeout(redial);
      redial = null;
      hangUp(lateBy);
    },
    comeBack(newTabId) {
      if (disposed || rejected) return;
      away = false;
      if (newTabId) currentTabId = newTabId;
      if (redial) clearTimeout(redial);
      if (connection) hangUp();
      dial();
    },
    isAway: () => away,
    dials: () => dials,
    isReconnecting: () => !away && !disposed && !rejected && (redial !== null || (connection !== null && !opened)),
    isRejected: () => rejected,
    dispose: () => socket.close(),
  };
}
