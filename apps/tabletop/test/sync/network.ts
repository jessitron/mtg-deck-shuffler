import type { WebSocketMinimal } from "@tldraw/sync-core";

export type Direction = "client→server" | "server→client";

export interface Frame {
  direction: Direction;
  client: string;
  sessionId: string;
  text: string;
}

/** What travels on one connection. `open` is the ws upgrade; `close` is a close frame. */
type Envelope = { kind: "open" } | { kind: "frame"; text: string } | { kind: "close"; code?: number; reason?: string };

interface InFlight {
  envelope: Envelope;
  deliverAt: number;
  sentAt: number;
}

/** The client's end of a connection: what the network hands across to it. */
export interface ClientEnd {
  opened(): void;
  received(text: string): void;
  closed(code?: number, reason?: string): void;
}

/** Watches the wire at the server's edge. The reference model listens here. */
export interface WireObserver {
  /** Just before the server hears this. */
  serverReceives?(connection: Connection, text: string): void;
  serverReceived?(connection: Connection, text: string): void;
  clientReceived?(connection: Connection, text: string): void;
}

/**
 * One ws connection. Frames in each direction arrive in order (ws is ordered), each after the
 * client's link latency. A side that has closed drops what still arrives for it.
 */
export interface Connection {
  readonly id: number;
  readonly client: string;
  /** What the client sent as `?sessionId=`: tldraw's tab id. The table doesn't use it. */
  readonly tabId: string;
  /** The session the table gave this connection when it opened; empty until then. */
  readonly sessionId: string;
  /** Client to server. */
  send(text: string): void;
  /** The client hangs up. Its close frame reaches the server `lateBy` ms after the usual latency. */
  hangUp(lateBy?: number): void;
  isClosedByClient(): boolean;
  inFlight(): number;
}

interface Link {
  latencyMs: number;
  /** Each frame takes up to this much longer than the latency, drawn from the seed. Connections race; one connection stays in order. */
  jitterMs: number;
  partitioned: boolean;
}

interface Queue {
  direction: Direction;
  items: InFlight[];
  connection: ConnectionState;
}

interface ConnectionState extends Connection {
  readonly toServer: Queue;
  readonly toClient: Queue;
  readonly serverSocket: WebSocketMinimal;
  readonly clientEnd: ClientEnd;
  clientClosed: boolean;
  serverCloseEventFired: boolean;
  /** Nothing gets through any more, either way. */
  dead: boolean;
  fireServerClose(): void;
}

export interface NetworkOptions {
  random: () => number;
  now: () => number;
  observer?: WireObserver;
  frameLog?: Frame[];
  defaultLatencyMs?: number;
}

/** All the network needs of a table: a socket connects, and the table names its session. */
export interface TableEdge {
  connect(socket: WebSocketMinimal): string;
}

/** All a client needs of a network. */
export interface ClientNetwork {
  dial(client: string, tabId: string, clientEnd: ClientEnd): Connection;
}

/**
 * The simulated network between clients and one table. It reaches the table only through the
 * port and JSON text frames, so it could stand in front of a real socket later. Every choice it
 * makes comes from `random` (seeded) or from an explicit fault.
 */
export interface SimulatedNetwork extends ClientNetwork {
  /** The session the table gave this connection. */
  sessionOf(connectionId: number | undefined): string | undefined;
  /** Delivers every frame that is due and not held by a partition, earliest first. Returns how many. */
  deliverDue(): number;
  /** Frames that could be delivered once due: everything in flight on links that aren't partitioned. */
  deliverable(): number;
  /** Frames held by a partition. */
  held(): number;
  setLatency(client: string, ms: number, jitterMs?: number): void;
  partition(client: string): void;
  heal(client?: string): void;
  isPartitioned(client: string): boolean;
  /**
   * The client's connection dies with everything in flight, as when a laptop changes networks: the client can dial again, and isn't
   * told. Nor is the server, unless it `serverHears`. False when there's none open.
   */
  killLine(client: string, serverHears: boolean): boolean;
  /** An end of a dead connection that hasn't noticed yet. */
  isAnyoneFooled(): boolean;
  /** Faults beyond what ws promises. Each returns false when there was nothing to act on. */
  duplicateFrame(client: string, direction: Direction): boolean;
  dropFrame(client: string, direction: Direction): boolean;
  swapFrames(client: string, direction: Direction): boolean;
}

export function startNetwork(table: TableEdge, { random, now, observer = {}, frameLog, defaultLatencyMs = 0 }: NetworkOptions): SimulatedNetwork {
  const links = new Map<string, Link>();
  const connections: ConnectionState[] = [];
  let nextId = 1;
  let sent = 0;

  const linkOf = (client: string) => {
    let link = links.get(client);
    if (!link) {
      link = { latencyMs: defaultLatencyMs, jitterMs: 0, partitioned: false };
      links.set(client, link);
    }
    return link;
  };

  function enqueue(queue: Queue, envelope: Envelope, lateBy = 0) {
    if (queue.connection.dead) return;
    const link = linkOf(queue.connection.client);
    const last = queue.items.at(-1)?.deliverAt ?? 0;
    const jitter = link.jitterMs ? Math.floor(random() * (link.jitterMs + 1)) : 0;
    const deliverAt = Math.max(now() + link.latencyMs + jitter + lateBy, last);
    queue.items.push({ envelope, deliverAt, sentAt: sent++ });
  }

  function dial(client: string, tabId: string, clientEnd: ClientEnd): Connection {
    const serverListeners: Record<"message" | "close" | "error", Set<(event: any) => void>> = {
      message: new Set(),
      close: new Set(),
      error: new Set(),
    };
    const connection = {} as ConnectionState;
    const serverSocket: WebSocketMinimal = {
      readyState: 0,
      send(text: string) {
        if (serverSocket.readyState !== 1) return;
        enqueue(connection.toClient, { kind: "frame", text });
      },
      close(code?: number, reason?: string) {
        if (serverSocket.readyState !== 1) return;
        serverSocket.readyState = 2;
        enqueue(connection.toClient, { kind: "close", code, reason });
      },
      addEventListener(type: "message" | "close" | "error", listener: (event: any) => void) {
        serverListeners[type].add(listener);
      },
      removeEventListener(type: "message" | "close" | "error", listener: (event: any) => void) {
        serverListeners[type].delete(listener);
      },
    };

    function fireServerClose() {
      if (connection.serverCloseEventFired) return;
      connection.serverCloseEventFired = true;
      serverSocket.readyState = 3;
      for (const l of [...serverListeners.close]) l({});
    }

    Object.assign(connection, {
      id: nextId++,
      client,
      tabId,
      sessionId: "",
      serverSocket,
      clientEnd,
      clientClosed: false,
      serverCloseEventFired: false,
      dead: false,
      fireServerClose,
      send(text: string) {
        if (connection.clientClosed) return;
        enqueue(connection.toServer, { kind: "frame", text });
      },
      hangUp(lateBy = 0) {
        if (connection.clientClosed) return;
        connection.clientClosed = true;
        enqueue(connection.toServer, { kind: "close" }, lateBy);
      },
      isClosedByClient: () => connection.clientClosed,
      inFlight: () => connection.toServer.items.length + connection.toClient.items.length,
      deliverToServer(envelope: Envelope) {
        switch (envelope.kind) {
          case "open":
            serverSocket.readyState = 1;
            (connection as { sessionId: string }).sessionId = table.connect(serverSocket);
            enqueue(connection.toClient, { kind: "open" });
            return;
          case "frame":
            if (serverSocket.readyState === 0 || serverSocket.readyState === 3) return;
            frameLog?.push({ direction: "client→server", client, sessionId: connection.sessionId, text: envelope.text });
            observer.serverReceives?.(connection, envelope.text);
            for (const l of [...serverListeners.message]) l({ data: envelope.text });
            observer.serverReceived?.(connection, envelope.text);
            return;
          case "close":
            fireServerClose();
            return;
        }
      },
      deliverToClient(envelope: Envelope) {
        if (connection.clientClosed) {
          if (envelope.kind === "close") fireServerCloseAfterHandshake();
          return;
        }
        switch (envelope.kind) {
          case "open":
            clientEnd.opened();
            return;
          case "frame":
            frameLog?.push({ direction: "server→client", client, sessionId: connection.sessionId, text: envelope.text });
            clientEnd.received(envelope.text);
            observer.clientReceived?.(connection, envelope.text);
            return;
          case "close":
            connection.clientClosed = true;
            clientEnd.closed(envelope.code, envelope.reason);
            fireServerCloseAfterHandshake();
            return;
        }
      },
    });
    // The client answers a server's close frame; the server's close event fires when that answer lands.
    function fireServerCloseAfterHandshake() {
      if (connection.toServer.items.some((i) => i.envelope.kind === "close")) return;
      enqueue(connection.toServer, { kind: "close" });
    }
    (connection as { toServer: Queue }).toServer = { direction: "client→server", items: [], connection };
    (connection as { toClient: Queue }).toClient = { direction: "server→client", items: [], connection };
    connections.push(connection);
    enqueue(connection.toServer, { kind: "open" });
    return connection;
  }

  const queues = () => connections.flatMap((c) => [c.toServer, c.toClient]);
  const open = (q: Queue) => !linkOf(q.connection.client).partitioned;

  function deliverDue(): number {
    let delivered = 0;
    for (;;) {
      const t = now();
      const due = queues().filter((q) => q.items.length > 0 && q.items[0].deliverAt <= t && open(q));
      if (due.length === 0) break;
      const first = (q: Queue) => q.items[0];
      const q = due.reduce((a, b) => (first(b).deliverAt < first(a).deliverAt || (first(b).deliverAt === first(a).deliverAt && first(b).sentAt < first(a).sentAt) ? b : a));
      const { envelope } = q.items.shift()!;
      const c = q.connection as ConnectionState & { deliverToServer(e: Envelope): void; deliverToClient(e: Envelope): void };
      if (q.direction === "client→server") c.deliverToServer(envelope);
      else c.deliverToClient(envelope);
      delivered++;
    }
    for (let i = connections.length - 1; i >= 0; i--) {
      const c = connections[i];
      if (c.inFlight() === 0 && c.clientClosed && (c.serverCloseEventFired || (c.dead && c.serverSocket.readyState !== 1))) connections.splice(i, 1);
    }
    return delivered;
  }

  const count = (pred: (q: Queue) => boolean) => queues().filter(pred).reduce((n, q) => n + q.items.length, 0);

  function queueOf(client: string, direction: Direction): Queue | undefined {
    const live = connections.filter((c) => c.client === client);
    const withFrames = live.map((c) => (direction === "client→server" ? c.toServer : c.toClient)).filter((q) => q.items.some((i) => i.envelope.kind === "frame"));
    return withFrames.at(-1);
  }

  const frameIndexes = (q: Queue) => q.items.flatMap((item, i) => (item.envelope.kind === "frame" ? [i] : []));

  return {
    dial,
    sessionOf: (id) => connections.find((c) => c.id === id)?.sessionId || undefined,
    deliverDue,
    deliverable: () => count(open),
    held: () => count((q) => !open(q)),
    setLatency(client, ms, jitterMs = 0) {
      linkOf(client).latencyMs = ms;
      linkOf(client).jitterMs = jitterMs;
    },
    partition(client) {
      linkOf(client).partitioned = true;
    },
    heal(client) {
      for (const [name, link] of links) if (client === undefined || name === client) link.partitioned = false;
    },
    isPartitioned: (client) => linkOf(client).partitioned,
    killLine(client, serverHears) {
      const line = connections.find((c) => c.client === client && !c.clientClosed && !c.dead && c.serverSocket.readyState === 1);
      if (!line) return false;
      line.dead = true;
      line.toServer.items.length = line.toClient.items.length = 0;
      if (serverHears) line.fireServerClose();
      return true;
    },
    isAnyoneFooled: () => connections.some((c) => c.dead && (!c.clientClosed || c.serverSocket.readyState === 1)),
    duplicateFrame(client, direction) {
      const q = queueOf(client, direction);
      if (!q) return false;
      const i = frameIndexes(q)[0];
      q.items.splice(i + 1, 0, { ...q.items[i] });
      return true;
    },
    dropFrame(client, direction) {
      const q = queueOf(client, direction);
      if (!q) return false;
      q.items.splice(frameIndexes(q)[0], 1);
      return true;
    },
    swapFrames(client, direction) {
      const q = queueOf(client, direction);
      const frames = q ? frameIndexes(q) : [];
      if (!q || frames.length < 2) return false;
      const [i, j] = frames;
      [q.items[i].envelope, q.items[j].envelope] = [q.items[j].envelope, q.items[i].envelope];
      return true;
    },
  };
}
