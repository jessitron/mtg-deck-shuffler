import { isDeepStrictEqual } from "node:util";
import { InstancePresenceRecordType, type TLRecord } from "@tldraw/tlschema";
import { tldrawSyncTable, type SyncTable, type SyncTableOptions } from "../../src/server/syncTable";
import { tableSchema } from "../../src/server/tableSchema";
import { startClientEndpoint, type ClientEndpoint } from "./clientEndpoint";
import { startEditorClient, type EditorClient } from "./editorClient";
import { startHeadlessClient, type HeadlessClient } from "./headlessClient";
import { startNetwork, type Frame, type SimulatedNetwork } from "./network";
import { startReferenceModel, type ReferenceModel } from "./referenceModel";
import { pointAt } from "./playerActions";
import { applyServerWrites, type ServerWrite } from "./serverWrite";
import { changedPairs, startSyncInvariants, type SyncInvariants } from "./syncInvariants";
import { FRAME_MS } from "./simulatedTime";
import { watchTabTelemetry } from "./tabTelemetry";
import type { Simulation } from "./simulation";
import { applyClientEdit, compileServerEdit, PAGE_ID, type ClientEdit, type ServerEdit } from "./wireOps";

/** A bare store with a sync client, or a tab running the Editor. */
export type ClientKind = "headless" | "editor";
export type TableClient = HeadlessClient | EditorClient;

/** A player's browser tab: a tldraw client over its own endpoint. */
interface Player {
  endpoint: ClientEndpoint;
  client: TableClient;
  sessions: number;
  unwatch(): void;
}

/** Steps with nothing in flight before Quiesce calls the table idle: longer than tldraw's 30 fps throttle plus the server's data debounce. */
const QUIET_STEPS = 6;
const QUIESCE_LIMIT_MS = 60_000;

/**
 * A client is holding work when a push or the applying of server data waits on its next sync
 * frame. Alone at the table (presence mode "solo") a client syncs once a second, not 30 times.
 */
function holdsWork(client: TableClient): boolean {
  return (client.sync as unknown as { fpsScheduler: { fpsQueue: unknown[] } }).fpsScheduler.fpsQueue.length > 0;
}

/**
 * What a tab's user changed that it hasn't heard confirmed: the sync client's speculative changes
 * (pushes in flight, and changes made offline), and changes still waiting for the store to hand
 * them to the client on the next frame. Both read private tldraw fields.
 */
function unconfirmedChanges(client: TableClient): Array<[TLRecord | undefined, TLRecord | undefined]> {
  const speculative = (client.sync as unknown as { speculativeChanges: Parameters<typeof changedPairs>[0] }).speculativeChanges;
  const waiting = (client.store as unknown as { historyAccumulator: { _history: Array<{ changes: Parameters<typeof changedPairs>[0]; source: string }> } }).historyAccumulator._history;
  return [speculative, ...waiting.filter((e) => e.source === "user").map((e) => e.changes)].flatMap(changedPairs);
}

const byId = (records: TLRecord[]) => Object.fromEntries(records.map((r) => [r.id, r]));
const flushMicrotasks = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * One table under simulation: a SyncTable, the network in front of it, the players, and the
 * reference model watching the wire. Commands drive it; oracles read it.
 */
export interface SimulatedTable {
  readonly seed: number;
  /** Adds a line to the readable trace of the run. */
  note(line: string): void;
  notes(): string[];
  /** Counts something that happened, for the run's stats. */
  count(what: string): void;
  counts(): Record<string, number>;
  readonly syncTable: SyncTable;
  readonly network: SimulatedNetwork;
  readonly model: ReferenceModel;
  /** O5, watching every tab. */
  readonly invariants: SyncInvariants;
  players(): string[];
  client(name: string): TableClient;
  /** An Editor client, once its table has loaded. */
  editorClient(name: string): EditorClient;
  join(name: string, kind?: ClientKind): void;
  edit(name: string, edits: ClientEdit[]): void;
  movePointer(name: string, x: number, y: number): void;
  serverWrite(edits: ServerEdit[]): Promise<"landed" | "refused">;
  /** A server write the app makes: furniture, a card arriving. */
  writeOnServer(writes: ServerWrite[]): Promise<"landed" | "refused">;
  goAway(name: string, closeLateBy: number): void;
  comeBack(name: string, newSession: boolean): void;
  reload(name: string): void;
  advance(ms: number): void;
  /** Delivers everything deliverable and runs timers until nothing is in flight. False if it never settles. */
  quiesce(): boolean;
  /** O1: every client that's connected holds the server's records. Returns what differs. */
  divergence(): string[];
  /** Players whose Editor has crashed: a browser shows tldraw's crash screen, and the player reloads. O1 doesn't hold them to the server. */
  crashed(): string[];
  /** Clients the server refused for good, with the reason their client was given. */
  rejected(): string[];
  /** Clients that should be connected but aren't. */
  stranded(): string[];
  dials(name: string): number;
  /** Session ids the table let go of, in order. */
  removedSessions(): string[];
  /** What tldraw logged while running: errors and warnings. */
  logged(): string[];
  end(): void;
}

export interface SimulatedTableOptions {
  maxMessageChars?: number;
  frameLog?: Frame[];
  opensRace?: boolean;
  /** The adapter under test; tldraw's by default. */
  adapter?: (options: SyncTableOptions) => SyncTable;
  /**
   * Treat a tab that isn't connected to the table as visibly offline, even when it's stuck waiting
   * for a connect reply that will never come. That stuck tab is how cards jump home
   * (`cardsJumpToEntryPosition.test.ts`); turn this on to look past it.
   */
  forgiveStuckTabs?: boolean;
}

export function startSimulatedTable(sim: Simulation, { maxMessageChars, frameLog, opensRace, adapter = tldrawSyncTable, forgiveStuckTabs = false }: SimulatedTableOptions = {}): SimulatedTable {
  const removedSessions: string[] = [];
  const syncTable = adapter({
    schema: tableSchema,
    onSessionRemoved: ({ sessionId, numSessionsRemaining }) => {
      removedSessions.push(sessionId);
      invariants.sessionRemoved(sessionId, numSessionsRemaining);
    },
  });
  const model = startReferenceModel(syncTable);
  const invariants: SyncInvariants = startSyncInvariants(syncTable, () => sim.time.now(), () => `${sim.time.now() - sim.startedAt}ms`);
  const watchedTable: SyncTable = {
    ...syncTable,
    connect(sessionId, socket) {
      invariants.sessionConnected(sessionId);
      syncTable.connect(sessionId, socket);
    },
  };
  const network = startNetwork(watchedTable, {
    random: sim.choose,
    now: () => sim.time.now(),
    observer: {
      serverReceived(c, text) {
        model.observer.serverReceived?.(c, text);
        invariants.observer.serverReceived?.(c, text);
      },
      clientReceived: model.observer.clientReceived,
    },
    frameLog,
    opensRace,
  });
  const players = new Map<string, Player>();
  const logs: string[] = [];
  const notes: string[] = [];
  const counts: Record<string, number> = {};
  let delivered = 0;
  sim.time.afterEachStep(() => {
    delivered += network.deliverDue();
    invariants.serverChanged();
    invariants.observeTabs();
  });
  function uncaught(error: unknown) {
    logs.push(`uncaught: ${error instanceof Error ? error.message : String(error)}`);
    counts["uncaught error"] = (counts["uncaught error"] ?? 0) + 1;
  }
  sim.time.onUncaughtError(uncaught);

  const realError = console.error;
  const realWarn = console.warn;
  const capture = (level: string) => (...args: unknown[]) => logs.push(`${level}: ${args.map((a) => (a instanceof Error ? a.message : String(a))).join(" ")}`);
  console.error = capture("error");
  console.warn = capture("warn");

  /** The server handed this tab's session to another of its connections: its replies and patches go there. */
  const isDeaf = (endpoint: ClientEndpoint) => {
    const mine = endpoint.connectionId();
    return mine !== undefined && network.sessionHolder(endpoint.sessionId()) !== mine;
  };

  function connect(name: string, sessionId: string, kind: ClientKind): Player {
    const endpoint = startClientEndpoint({ name, sessionId, network, random: sim.choose, maxMessageChars });
    const client = kind === "editor" ? startEditorClient(endpoint.socket, { userName: name, onUncaughtError: uncaught }) : startHeadlessClient(endpoint.socket);
    let connectedOnce = false;
    const unwatch = invariants.watchTab(name, {
      store: client.store,
      connected: () => client.sync.isConnectedToRoom,
      reachable: () => !network.isPartitioned(name) && !isDeaf(endpoint),
      sessionId: () => endpoint.sessionId(),
      // A tab can mount on an empty store before its connect reply (tldrawSyncQuirks.test.ts); O5 starts watching at the reply.
      loaded: () => client.isLoaded() && (connectedOnce ||= client.sync.isConnectedToRoom),
      unconfirmed: () => unconfirmedChanges(client),
      visiblyOffline: () =>
        endpoint.isAway() || network.isPartitioned(name) || endpoint.isReconnecting() || (client.kind === "editor" && !!client.crash()) || (forgiveStuckTabs && !client.sync.isConnectedToRoom),
    });
    const unwatchTelemetry = watchTabTelemetry({
      name,
      client,
      socket: endpoint.socket,
      note: (line) => notes.push(`${sim.time.now() - sim.startedAt}ms ${line}`),
      count: (what) => (counts[what] = (counts[what] ?? 0) + 1),
      removedWaitingWrites: (ids) => invariants.connectReplyRemovedWaitingWrites(name, ids),
    });
    return {
      endpoint,
      client,
      sessions: 0,
      unwatch() {
        unwatchTelemetry();
        unwatch();
      },
    };
  }

  const player = (name: string) => {
    const p = players.get(name);
    if (!p) throw new Error(`no player ${name}`);
    return p;
  };

  function quiesce(): boolean {
    let quiet = 0;
    for (let elapsed = 0; elapsed < QUIESCE_LIMIT_MS; elapsed += FRAME_MS) {
      delivered = 0;
      sim.time.advance(FRAME_MS);
      const reconnecting = [...players.values()].some((p) => p.endpoint.isReconnecting() && !network.isPartitioned(p.endpoint.name));
      const holding = [...players.values()].some((p) => p.client.sync.isConnectedToRoom && holdsWork(p.client));
      quiet = delivered === 0 && network.deliverable() === 0 && !reconnecting && !holding ? quiet + 1 : 0;
      if (quiet >= QUIET_STEPS) return true;
    }
    return false;
  }

  async function writeOnServer(writes: ServerWrite[]): Promise<"landed" | "refused"> {
    let outcome: "landed" | "refused" = "landed";
    await applyServerWrites(syncTable, writes).catch(() => (outcome = "refused"));
    await flushMicrotasks();
    if (outcome === "landed") model.serverWriteLanded(writes);
    invariants.serverChanged();
    model.checkTable("after a server write");
    return outcome;
  }

  const hasCrashed = (p: Player) => p.client.kind === "editor" && !!p.client.crash();

  const expectedOnline = (p: Player) => !p.endpoint.isAway() && !p.endpoint.isRejected() && !network.isPartitioned(p.endpoint.name);

  return {
    seed: sim.seed,
    note: (line) => notes.push(`${sim.time.now() - sim.startedAt}ms ${line}`),
    notes: () => [...notes],
    count(what) {
      counts[what] = (counts[what] ?? 0) + 1;
    },
    counts: () => ({ ...counts }),
    syncTable,
    network,
    model,
    invariants,
    players: () => [...players.keys()],
    client: (name) => player(name).client,
    editorClient(name) {
      const c = player(name).client;
      if (c.kind !== "editor") throw new Error(`${name} has no Editor`);
      return c;
    },
    join(name, kind = "headless") {
      players.set(name, connect(name, `${name}-tab`, kind));
    },
    edit(name, edits) {
      const { client } = player(name);
      for (const e of edits) applyClientEdit(client.store, e);
    },
    movePointer(name, x, y) {
      const { client } = player(name);
      if (client.kind === "editor") {
        if (client.isLoaded()) pointAt(client, { x, y });
        return;
      }
      client.setPresence(
        InstancePresenceRecordType.create({
          id: InstancePresenceRecordType.createId(name),
          userId: `user:${name}`,
          userName: name,
          currentPageId: PAGE_ID as never,
          cursor: { x, y, type: "default", rotation: 0 },
        })
      );
    },
    serverWrite: (edits) => writeOnServer(edits.map(compileServerEdit)),
    writeOnServer,
    goAway(name, closeLateBy) {
      player(name).endpoint.goAway(closeLateBy);
    },
    comeBack(name, newSession) {
      const p = player(name);
      p.endpoint.comeBack(newSession ? `${name}-tab-${++p.sessions}` : undefined);
    },
    reload(name) {
      const p = player(name);
      const sessionId = p.endpoint.sessionId();
      p.unwatch();
      p.client.close();
      p.endpoint.dispose();
      players.set(name, { ...connect(name, sessionId, p.client.kind), sessions: p.sessions });
    },
    advance(ms) {
      sim.time.advance(ms);
    },
    quiesce,
    divergence() {
      const server = byId(syncTable.records());
      const found: string[] = [];
      for (const [name, p] of players) {
        if (!expectedOnline(p) || !p.client.sync.isConnectedToRoom || hasCrashed(p)) continue;
        const mine = byId(p.client.documentRecords());
        const ids = [...new Set([...Object.keys(server), ...Object.keys(mine)])].filter((id) => !isDeepStrictEqual(server[id], mine[id]) && !invariants.isPinned(name, id));
        if (ids.length) found.push(`${name} differs from the server on ${ids.join(", ")}`);
      }
      return found;
    },
    rejected: () => [...players].filter(([, p]) => p.endpoint.isRejected()).map(([name, p]) => `${name}: ${p.client.syncErrors().join(", ")}`),
    crashed: () => [...players].filter(([, p]) => hasCrashed(p)).map(([name]) => name),
    stranded: () => [...players].filter(([, p]) => expectedOnline(p) && !p.client.sync.isConnectedToRoom).map(([name]) => name),
    dials: (name) => player(name).endpoint.dials(),
    removedSessions: () => [...removedSessions],
    logged: () => [...logs],
    end() {
      for (const p of players.values()) {
        p.unwatch();
        p.client.close();
        p.endpoint.dispose();
      }
      console.error = realError;
      console.warn = realWarn;
    },
  };
}
