import { randomUUID } from "node:crypto";
import { InstancePresenceRecordType } from "@tldraw/tlschema";
import { cardShapeId } from "../../../src/shared/mtgCardShape";
import { startClientEndpoint, type ClientEndpoint } from "../clientEndpoint";
import { startHeadlessClient, type HeadlessClient } from "../headlessClient";
import { realNetwork } from "../realNetwork";
import { PAGE_ID } from "../wireOps";
import type { LoadDriver, LoadPlayer } from "./loadDriver";
import { OnTheWay } from "./onTheWay";
import { RECONNECT_WITHIN_MS, sleep, until } from "./waiting";

interface Tab {
  name: string;
  cardId: string;
  x?: number;
  endpoint: ClientEndpoint;
  client: HeadlessClient;
}

const presenceOf = (name: string, x: number) =>
  InstancePresenceRecordType.create({
    id: InstancePresenceRecordType.createId(name),
    userId: `user:${name}`,
    userName: name,
    currentPageId: PAGE_ID as never,
    cursor: { x, y: 0, type: "default", rotation: 0 },
  });

const isOnline = ({ client }: Tab) => client.isLoaded() && client.sync.isConnectedToRoom;

/** Players on tldraw's page. Every step of a drag changes the table, and the last one is the drop. */
export function tldrawDriver(serverUrl: string): LoadDriver {
  const steps = new OnTheWay<Tab>();
  let moves = 0;
  let acknowledged: number[] = [];

  /** From a push going out until the server's word on it is back. */
  function timeAcknowledgments({ socket }: ClientEndpoint) {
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
        acknowledged.push(performance.now() - at);
      }
    });
    socket.onStatusChange(() => sent.clear());
  }

  function openTab(name: string, card: string, network: ReturnType<typeof realNetwork>): Tab {
    const endpoint = startClientEndpoint({ name, tabId: randomUUID(), network, random: Math.random });
    const tab: Tab = { name, cardId: cardShapeId(card), endpoint, client: startHeadlessClient(endpoint.socket) };
    timeAcknowledgments(endpoint);
    tab.client.store.listen(
      ({ changes }) => {
        for (const [, after] of Object.values(changes.updated) as any[]) steps.shown(tab, after.id, after.x);
      },
      { source: "remote", scope: "document" }
    );
    return tab;
  }

  function player(tab: Tab, table: readonly Tab[]): LoadPlayer {
    const { client, endpoint, cardId, name } = tab;
    return {
      isOnline: () => isOnline(tab),
      shows: (instanceId) => client.store.has(cardShapeId(instanceId) as never),
      step() {
        const x = (tab.x ?? (client.store.get(cardId as never) as any).x) + 1;
        tab.x = x;
        moves++;
        steps.sent(
          cardId,
          x,
          table.filter((t) => t !== tab && isOnline(t))
        );
        client.store.update(cardId as never, (r: any) => ({ ...r, x }));
        client.setPresence(presenceOf(name, x));
      },
      letGo() {},
      async dropAndRedial() {
        endpoint.goAway();
        await sleep(500 + Math.random() * 1_500);
        const at = performance.now();
        endpoint.comeBack();
        return (await until(() => isOnline(tab), RECONNECT_WITHIN_MS)) ? performance.now() - at : Infinity;
      },
      leave() {
        client.close();
        endpoint.dispose();
      },
    };
  }

  return {
    stepsPerSecond: 30,
    sitDown(slug, seats) {
      const network = realNetwork(serverUrl, slug);
      const table = seats.map(({ card }, i) => openTab(`${slug}-p${i}`, card, network));
      return table.map((tab) => player(tab, table));
    },
    isSettled: () => steps.unseen() === 0,
    dropsAccepted: () => 0,
    takeMeasures() {
      const measures = { counts: { moves, moves_unseen: steps.unseen() }, latencies: { fan_out: steps.take(), ack: acknowledged } };
      moves = 0;
      acknowledged = [];
      return measures;
    },
  };
}
