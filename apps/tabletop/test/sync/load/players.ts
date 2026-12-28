import { randomUUID } from "node:crypto";
import { InstancePresenceRecordType, type TLRecord } from "@tldraw/tlschema";
import { cardShapeId } from "../../../src/shared/mtgCardShape";
import { card } from "../cards";
import { startClientEndpoint, type ClientEndpoint } from "../clientEndpoint";
import { startHeadlessClient, type HeadlessClient } from "../headlessClient";
import { realNetwork } from "../realNetwork";
import { PAGE_ID } from "../wireOps";

/** Milliseconds, and what they were of. */
export interface Latencies {
  /** From a move at one tab until the last other tab at the table shows it, or a later one. */
  fanOut: number[];
  /** From a change going out until the server's word on it is back. */
  acknowledged: number[];
}

export interface LoadTable {
  slug: string;
  players: LoadPlayer[];
}

export interface LoadPlayer {
  name: string;
  /** The card this player drags. Its x only grows, so a tab that shows a later x has shown them all. */
  cardId: string;
  x: number;
  endpoint: ClientEndpoint;
  client: HeadlessClient;
}

/** Moves on their way: which peers have yet to show them. */
interface MoveInFlight {
  x: number;
  at: number;
  waiting: Set<LoadPlayer>;
}

const presenceOf = (name: string, x: number) =>
  InstancePresenceRecordType.create({
    id: InstancePresenceRecordType.createId(name),
    userId: `user:${name}`,
    userName: name,
    currentPageId: PAGE_ID as never,
    cursor: { x, y: 0, type: "default", rotation: 0 },
  });

export const isOnline = (p: LoadPlayer) => p.client.isLoaded() && p.client.sync.isConnectedToRoom;

export class LoadDriver {
  readonly latencies: Latencies = { fanOut: [], acknowledged: [] };
  moves = 0;
  private inFlight = new Map<string, MoveInFlight[]>();

  constructor(private readonly serverUrl: string) {}

  /** Players sit down at a table, each with a card of their own. */
  sitDown(slug: string, players: number): LoadTable {
    const table: LoadTable = { slug, players: [] };
    const network = realNetwork(this.serverUrl, slug);
    for (let i = 0; i < players; i++) {
      const name = `${slug}-p${i}`;
      const endpoint = startClientEndpoint({ name, tabId: randomUUID(), network, random: Math.random });
      const client = startHeadlessClient(endpoint.socket);
      const player: LoadPlayer = { name, cardId: cardShapeId(name), x: 0, endpoint, client };
      this.timeAcknowledgments(endpoint);
      client.store.listen(({ changes }) => this.shown(player, changes.updated as never), { source: "remote", scope: "document" });
      table.players.push(player);
    }
    return table;
  }

  putCards(table: LoadTable) {
    for (const p of table.players) p.client.store.put([{ ...card(PAGE_ID, 0, p.name) } as TLRecord]);
  }

  /** One step of a drag: the card, and the hand that moves it. */
  move(table: LoadTable, player: LoadPlayer) {
    player.x++;
    this.moves++;
    const moves = this.inFlight.get(player.cardId) ?? [];
    this.inFlight.set(player.cardId, moves);
    moves.push({ x: player.x, at: performance.now(), waiting: new Set(table.players.filter((p) => p !== player && isOnline(p))) });
    player.client.store.update(player.cardId as never, (r: any) => ({ ...r, x: player.x }));
    player.client.setPresence(presenceOf(player.name, player.x));
  }

  unseenMoves = () => [...this.inFlight.values()].reduce((n, moves) => n + moves.length, 0);

  /** The latencies since the last call. */
  takeLatencies(): Latencies {
    const taken = { fanOut: [...this.latencies.fanOut], acknowledged: [...this.latencies.acknowledged] };
    this.latencies.fanOut.length = this.latencies.acknowledged.length = 0;
    this.inFlight.clear();
    return taken;
  }

  leave(table: LoadTable) {
    for (const p of table.players) {
      p.client.close();
      p.endpoint.dispose();
    }
  }

  private shown(viewer: LoadPlayer, updated: Record<string, [any, any]>) {
    const now = performance.now();
    for (const [, after] of Object.values(updated)) {
      const moves = this.inFlight.get(after.id);
      if (!moves) continue;
      for (const m of moves) if (m.x <= after.x) m.waiting.delete(viewer);
      while (moves.length && moves[0].waiting.size === 0) this.latencies.fanOut.push(now - moves.shift()!.at);
    }
  }

  private timeAcknowledgments({ socket }: ClientEndpoint) {
    const sent = new Map<number, number>();
    const send = socket.sendMessage;
    socket.sendMessage = (msg: any) => {
      if (msg.type === "push" && msg.diff) sent.set(msg.clientClock, performance.now());
      send.call(socket, msg);
    };
    socket.onReceiveMessage((msg: any) => {
      for (const e of msg.type === "data" ? msg.data : [msg]) {
        const at = e.type === "push_result" && sent.get(e.clientClock);
        if (!at) continue;
        sent.delete(e.clientClock);
        this.latencies.acknowledged.push(performance.now() - at);
      }
    });
    socket.onStatusChange(() => sent.clear());
  }
}
