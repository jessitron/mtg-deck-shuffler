import { getTlsyncProtocolVersion, type NetworkDiff, type WebSocketMinimal } from "@tldraw/sync-core";
import type { TLRecord } from "@tldraw/tlschema";
import { tldrawSyncTable, type SyncTable, type SyncTableOptions } from "../../src/server/syncTable";

/**
 * Broken servers, each a real one with something wrong on the wire. A harness that never fails
 * proves nothing: every one of these must fail a check. One that passes names a check to write.
 */
type Adapter = (options: SyncTableOptions) => SyncTable;
export type Message = { type: string; [k: string]: any };

/** One connection, seen from between the client and the server. */
export interface Wire {
  /** Which connection to this table, from 1. */
  readonly nth: number;
  toClient(message: Message): void;
  toServer(message: Message): void;
  isOpen(): boolean;
}

export interface Tampering {
  /** What the server gets in place of a client's message; null for nothing. */
  incoming?(message: Message, wire: Wire): Message | null;
  /** What the client gets in place of a server's message; null for nothing. */
  outgoing?(message: Message, wire: Wire): Message | null;
  /** The server is about to write. */
  beforeWrite?(): void;
}

/** Stands between a table and its sockets. Messages must come unchunked. */
export function tamperWithTheWire(connect: (socket: WebSocketMinimal) => string, { incoming, outgoing }: Tampering): (socket: WebSocketMinimal) => string {
  let connections = 0;
  return (socket) => {
    let hear: (event: any) => void = () => {};
    const wire: Wire = {
      nth: ++connections,
      toClient: (m) => socket.send(JSON.stringify(m)),
      toServer: (m) => hear({ data: JSON.stringify(m) }),
      isOpen: () => socket.readyState === 1,
    };
    const wrapped = new Map<unknown, (event: any) => void>();
    const between: WebSocketMinimal = {
      get readyState() {
        return socket.readyState;
      },
      close: (code, reason) => socket.close(code, reason),
      send(text) {
        const message = outgoing ? outgoing(JSON.parse(text), wire) : JSON.parse(text);
        if (message) wire.toClient(message);
      },
      addEventListener(type, listener) {
        const listen =
          type !== "message" || !incoming
            ? listener
            : (event: any) => {
                const message = incoming(JSON.parse(event.data), wire);
                if (message) (listener as (event: any) => void)({ data: JSON.stringify(message) });
              };
        if (type === "message") hear = listener as (event: any) => void;
        wrapped.set(listener, listen);
        socket.addEventListener?.(type, listen);
      },
      removeEventListener(type, listener) {
        socket.removeEventListener?.(type, wrapped.get(listener) ?? (listener as any));
      },
    };
    return connect(between);
  };
}

/** Wraps an adapter. `tampering` is called once per table, so what it remembers is one run's. */
function tamperWith(adapter: Adapter, tampering: () => Tampering): Adapter {
  return (options) => {
    const table = adapter(options);
    const tricks = tampering();
    return {
      ...table,
      connect: tamperWithTheWire(table.connect, tricks),
      write(transaction) {
        tricks.beforeWrite?.();
        return table.write(transaction);
      },
    };
  };
}

const evil = (tampering: () => Tampering) => tamperWith(tldrawSyncTable, tampering);

/** Rewrites each event of a data message; null drops it. */
function eachEvent(message: Message, change: (event: Message) => Message | null): Message | null {
  if (message.type !== "data") return message;
  const data = message.data.map(change).filter(Boolean);
  return data.length ? { ...message, data } : null;
}

const changesTheTable = (diff: NetworkDiff<TLRecord> | undefined) => Object.keys(diff ?? {}).some((id) => !id.startsWith("instance_presence:"));

const without = (diff: NetworkDiff<TLRecord>, drop: (id: string, op: readonly unknown[]) => boolean) =>
  Object.fromEntries(Object.entries(diff).filter(([id, op]) => !drop(id, op)));

/** Says yes to every fifth change to the table, and forgets it. */
export const dropsActionsSilently = evil(() => {
  let pushes = 0;
  return {
    incoming(message, wire) {
      if (message.type !== "push" || !changesTheTable(message.diff) || ++pushes % 5) return message;
      wire.toClient({ type: "data", data: [{ type: "push_result", clientClock: message.clientClock, serverClock: 0, action: "commit" }] });
      return null;
    },
  };
});

/** Says yes to every fifth change to the table at once, and makes it later, on top of what came since. */
export const appliesStaleActions = evil(() => {
  let pushes = 0;
  const answered = new Set<string>();
  const key = (wire: Wire, clientClock: number) => `${wire.nth} ${clientClock}`;
  return {
    incoming(message, wire) {
      if (message.type !== "push" || !changesTheTable(message.diff) || ++pushes % 5) return message;
      answered.add(key(wire, message.clientClock));
      wire.toClient({ type: "data", data: [{ type: "push_result", clientClock: message.clientClock, serverClock: 0, action: "commit" }] });
      setTimeout(() => wire.toServer(message), 300);
      return null;
    },
    outgoing: (message, wire) => eachEvent(message, (e) => (e.type === "push_result" && answered.has(key(wire, e.clientClock)) ? null : e)),
  };
});

/** Writes to the table itself, and tells no one: its next news to each client is lost. */
export const keepsItsOwnActionsQuiet = evil(() => {
  let writes = 0;
  const told = new Map<number, number>();
  return {
    beforeWrite: () => void writes++,
    outgoing(message, wire) {
      return eachEvent(message, (e) => {
        if (e.type !== "patch" || !changesTheTable(e.diff) || (told.get(wire.nth) ?? 0) === writes) return e;
        told.set(wire.nth, writes);
        return null;
      });
    },
  };
});

/** Greets a returning client with the table as the first client found it. */
export const resendsAStaleTable = evil(() => {
  let first: Message | undefined;
  return {
    outgoing(message, wire) {
      if (message.type !== "connect") return message;
      if (wire.nth <= 3) {
        first ??= message;
        return message;
      }
      return { ...message, hydrationType: "wipe_all", diff: first!.diff };
    },
  };
});

/** When a connection closes, goes deaf to the newest one instead of forgetting the closed one. */
export const talksToADeadConnection = evil(() => {
  const wires: Wire[] = [];
  return {
    incoming(message, wire) {
      if (!wires.includes(wire)) wires.push(wire);
      return message;
    },
    outgoing(message, wire) {
      const closed = wires.filter((w) => !w.isOpen()).length;
      return closed > 0 && wire === wires.at(-1) && message.type === "data" ? null : message;
    },
  };
});

/** Greets a client with no table, and sends the table along in a moment. */
export const showsAnEmptyTableFirst = evil(() => ({
  outgoing(message, wire) {
    if (message.type !== "connect" || !changesTheTable(message.diff)) return message;
    const isShape = (id: string) => id.startsWith("shape:");
    setTimeout(() => {
      if (wire.isOpen()) wire.toClient({ type: "data", data: [{ type: "patch", serverClock: message.serverClock, diff: without(message.diff, (id) => !isShape(id)) }] });
    }, 100);
    return { ...message, diff: without(message.diff, isShape) };
  },
}));

/** Never tells anyone that a player's gone. */
export const keepsPresenceOfTheGone = evil(() => ({
  outgoing: (message) => eachEvent(message, (e) => (e.type === "patch" ? { ...e, diff: without(e.diff, (id, op) => id.startsWith("instance_presence:") && op[0] === "remove") } : e)),
}));

/** Tells a player about their own action, late, as if it were someone else's. */
export const echoesActionsAsNews = evil(() => ({
  incoming(message, wire) {
    if (message.type === "push" && changesTheTable(message.diff))
      setTimeout(() => {
        if (wire.isOpen()) wire.toClient({ type: "data", data: [{ type: "patch", serverClock: 0, diff: without(message.diff, (id) => id.startsWith("instance_presence:")) }] });
      }, 200);
    return message;
  },
}));

/** Lets any client in, whatever version it speaks. */
export const letsOldClientsIn = evil(() => ({
  incoming: (message) => (message.type === "connect" ? { ...message, protocolVersion: getTlsyncProtocolVersion() } : message),
}));

/** Not evil: the nth connection comes from a tab on an old build. The aging happens at the server's edge, before the server under test sees it. */
export const withAnOldClient = (adapter: Adapter, nth: number): Adapter =>
  tamperWith(adapter, () => ({
    incoming: (message, wire) => (message.type === "connect" && wire.nth === nth ? { ...message, protocolVersion: 1 } : message),
  }));
