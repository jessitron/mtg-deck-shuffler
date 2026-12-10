import { isDeepStrictEqual } from "node:util";
import { InstancePresenceRecordType, type TLRecord } from "@tldraw/tlschema";
import { tldrawSyncTable, type SyncTable } from "../../src/server/syncTable";
import { tableSchema } from "../../src/server/tableSchema";
import { startClientEndpoint, type ClientEndpoint } from "./clientEndpoint";
import { startHeadlessClient, type HeadlessClient } from "./headlessClient";
import { startNetwork, type Direction, type Frame, type SimulatedNetwork } from "./network";
import { startReferenceModel, type ReferenceModel } from "./referenceModel";
import { applyServerWrites } from "./serverWrite";
import { FRAME_MS } from "./simulatedTime";
import type { Simulation } from "./simulation";
import { applyClientEdit, compileServerEdit, PAGE_ID, type ClientEdit, type ServerEdit } from "./wireOps";

/** A player's browser tab: a tldraw client over its own endpoint. */
interface Player {
  endpoint: ClientEndpoint;
  client: HeadlessClient;
  sessions: number;
}

/** Steps with nothing in flight before Quiesce calls the table idle: longer than tldraw's 30 fps throttle plus the server's data debounce. */
const QUIET_STEPS = 6;
const QUIESCE_LIMIT_MS = 60_000;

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
  readonly syncTable: SyncTable;
  readonly network: SimulatedNetwork;
  readonly model: ReferenceModel;
  players(): string[];
  client(name: string): HeadlessClient;
  join(name: string): void;
  edit(name: string, edits: ClientEdit[]): void;
  movePointer(name: string, x: number, y: number): void;
  serverWrite(edits: ServerEdit[]): Promise<"landed" | "refused">;
  goAway(name: string, closeLateBy: number): void;
  comeBack(name: string, newSession: boolean): void;
  reload(name: string): void;
  advance(ms: number): void;
  /** Delivers everything deliverable and runs timers until nothing is in flight. False if it never settles. */
  quiesce(): boolean;
  /** O1: every client that's connected holds the server's records. Returns what differs. */
  divergence(): string[];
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

export function startSimulatedTable(sim: Simulation, { maxMessageChars, frameLog, opensRace }: { maxMessageChars?: number; frameLog?: Frame[]; opensRace?: boolean } = {}): SimulatedTable {
  const removedSessions: string[] = [];
  const syncTable = tldrawSyncTable({ schema: tableSchema, onSessionRemoved: ({ sessionId }) => removedSessions.push(sessionId) });
  const model = startReferenceModel(syncTable);
  const network = startNetwork(syncTable, { random: sim.choose, now: () => sim.time.now(), observer: model.observer, frameLog, opensRace });
  const players = new Map<string, Player>();
  const logs: string[] = [];
  const notes: string[] = [];
  let delivered = 0;
  sim.time.afterEachStep(() => {
    delivered += network.deliverDue();
  });

  const realError = console.error;
  const realWarn = console.warn;
  const capture = (level: string) => (...args: unknown[]) => logs.push(`${level}: ${args.map((a) => (a instanceof Error ? a.message : String(a))).join(" ")}`);
  console.error = capture("error");
  console.warn = capture("warn");

  function connect(name: string, sessionId: string): Player {
    const endpoint = startClientEndpoint({ name, sessionId, network, random: sim.choose, maxMessageChars });
    return { endpoint, client: startHeadlessClient(endpoint.socket), sessions: 0 };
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
      quiet = delivered === 0 && network.deliverable() === 0 && !reconnecting ? quiet + 1 : 0;
      if (quiet >= QUIET_STEPS) return true;
    }
    return false;
  }

  const expectedOnline = (p: Player) => !p.endpoint.isAway() && !p.endpoint.isRejected() && !network.isPartitioned(p.endpoint.name);

  return {
    seed: sim.seed,
    note: (line) => notes.push(`${sim.time.now() - sim.startedAt}ms ${line}`),
    notes: () => [...notes],
    syncTable,
    network,
    model,
    players: () => [...players.keys()],
    client: (name) => player(name).client,
    join(name) {
      players.set(name, connect(name, `${name}-tab`));
    },
    edit(name, edits) {
      const { client } = player(name);
      for (const e of edits) applyClientEdit(client.store, e);
    },
    movePointer(name, x, y) {
      const { client } = player(name);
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
    async serverWrite(edits) {
      const writes = edits.map(compileServerEdit);
      let outcome: "landed" | "refused" = "landed";
      await applyServerWrites(syncTable, writes).catch(() => (outcome = "refused"));
      await flushMicrotasks();
      if (outcome === "landed") model.serverWriteLanded(writes);
      model.checkTable("after a server write");
      return outcome;
    },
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
      p.client.close();
      p.endpoint.dispose();
      players.set(name, { ...connect(name, sessionId), sessions: p.sessions });
    },
    advance(ms) {
      sim.time.advance(ms);
    },
    quiesce,
    divergence() {
      const server = byId(syncTable.records());
      const found: string[] = [];
      for (const [name, p] of players) {
        if (!expectedOnline(p) || !p.client.sync.isConnectedToRoom) continue;
        const mine = byId(p.client.documentRecords());
        const ids = [...new Set([...Object.keys(server), ...Object.keys(mine)])].filter((id) => !isDeepStrictEqual(server[id], mine[id]));
        if (ids.length) found.push(`${name} differs from the server on ${ids.join(", ")}`);
      }
      return found;
    },
    rejected: () => [...players].filter(([, p]) => p.endpoint.isRejected()).map(([name, p]) => `${name}: ${p.client.syncErrors().join(", ")}`),
    stranded: () => [...players].filter(([, p]) => expectedOnline(p) && !p.client.sync.isConnectedToRoom).map(([name]) => name),
    dials: (name) => player(name).endpoint.dials(),
    removedSessions: () => [...removedSessions],
    logged: () => [...logs],
    end() {
      for (const p of players.values()) {
        p.client.close();
        p.endpoint.dispose();
      }
      console.error = realError;
      console.warn = realWarn;
    },
  };
}

export type { Direction };
