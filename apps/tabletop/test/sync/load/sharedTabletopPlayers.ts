import { WebSocket } from "ws";
import { inOthersHands } from "../../../src/client/sharedTabletop/hold";
import { startSharedTabletopClient, type SharedTabletopClient, type SharedTabletopNetwork } from "../../../src/client/sharedTabletop/tableClient";
import type { Holding } from "../../../src/shared/sharedTabletop/protocol";
import type { LoadDriver, LoadPlayer, Seated } from "./loadDriver";
import { OnTheWay } from "./onTheWay";
import { RECONNECT_WITHIN_MS, until } from "./waiting";

/** Below every zone, so each drop lands on bare table. */
const LANE_Y = 5_000;
const GRAB = { x: 20, y: -30 };

interface Line {
  ws?: WebSocket;
  /** The first dial since the connection was last cut. */
  dialedAt?: number;
}

interface Tab {
  card: string;
  x?: number;
  holding?: Holding;
  /** The drop the server hasn't answered. */
  dropped?: { x: number; at: number };
  line: Line;
  client: SharedTabletopClient;
}

function overWs(serverUrl: string, slug: string, line: Line): SharedTabletopNetwork {
  return {
    dial({ opened, received, closed }, { client, dial, seatId = "" }) {
      line.dialedAt ??= performance.now();
      const query = new URLSearchParams({ client, dial: String(dial), seat: seatId });
      const ws = new WebSocket(`${serverUrl.replace(/^http/, "ws")}/tt/${slug}/connect?${query}`);
      line.ws = ws;
      ws.on("open", opened);
      ws.on("message", (data) => received(data.toString()));
      ws.on("close", closed);
      // A refused dial reports an error, then a close; the close is what the client acts on.
      ws.on("error", () => {});
      return { send: (text) => ws.readyState === WebSocket.OPEN && ws.send(text), hangUp: () => ws.close() };
    },
  };
}

/** Players on the shared tabletop's page. The steps of a drag are cursor messages that hold the card; the drop is the one change to the table. */
export function sharedTabletopDriver(serverUrl: string): LoadDriver {
  const steps = new OnTheWay<Tab>();
  const drops = new OnTheWay<Tab>();
  let moves = 0;
  let dropped = 0;
  let refused = 0;
  let accepted = 0;
  let unanswered = 0;
  let acknowledged: number[] = [];

  /** The server has answered this player's drop. */
  function answered(tab: Tab, { x, at }: { x: number; at: number }) {
    tab.dropped = undefined;
    unanswered--;
    if (tab.client.table()?.cards.get(tab.card)?.at.x !== x) return void refused++;
    accepted++;
    acknowledged.push(performance.now() - at);
  }

  /** Reads each card's place as the page draws it: in another's hand, or else on the table. */
  function look(tab: Tab, table: readonly Tab[]) {
    if (tab.dropped && tab.client.waiting() === 0) answered(tab, tab.dropped);
    const shown = tab.client.table();
    if (!shown) return;
    const hands = inOthersHands(shown, tab.client.cursors());
    for (const { card } of table) {
      if (card === tab.card) continue;
      const lies = shown.cards.get(card)?.at;
      const drawn = hands.get(card) ?? lies;
      if (drawn) steps.shown(tab, card, drawn.x);
      if (lies) drops.shown(tab, card, lies.x);
    }
  }

  function openTab(slug: string, { seatId, card }: Seated, table: readonly Tab[]): Tab {
    const line: Line = {};
    const client = startSharedTabletopClient({ network: overWs(serverUrl, slug, line), seatId, onChange: () => look(tab, table) });
    const tab: Tab = { card, line, client };
    return tab;
  }

  function player(tab: Tab, table: readonly Tab[]): LoadPlayer {
    const { card, client, line } = tab;
    const watching = () => table.filter((t) => t !== tab && t.client.isConnected());
    const pointerFor = (x: number) => ({ x: x - GRAB.x, y: LANE_Y - GRAB.y });

    function pickUp(): Holding {
      const { at, arrival } = client.table()!.cards.get(card)!;
      tab.x ??= at.x;
      return { card, arrival, from: at, grab: GRAB };
    }

    return {
      isOnline: () => client.isConnected(),
      shows: (instanceId) => client.table()?.cards.has(instanceId) ?? false,
      step() {
        tab.holding ??= pickUp();
        const x = ++tab.x!;
        moves++;
        steps.sent(card, x, watching());
        client.pointAt(pointerFor(x), tab.holding);
      },
      letGo() {
        if (!tab.holding) return;
        const { arrival } = tab.holding;
        const x = ++tab.x!;
        tab.holding = undefined;
        tab.dropped = { x, at: performance.now() };
        dropped++;
        unanswered++;
        drops.sent(card, x, watching());
        const outcome = client.drop([{ card, arrival, to: { x, y: LANE_Y } }], pointerFor(x));
        if (outcome !== "done") throw new Error(`a drop came to nothing: ${outcome}`);
      },
      async dropAndRedial() {
        line.dialedAt = undefined;
        line.ws!.close();
        const back = await until(() => line.dialedAt !== undefined && client.isConnected(), RECONNECT_WITHIN_MS);
        return back ? performance.now() - line.dialedAt! : Infinity;
      },
      leave: () => client.close(),
    };
  }

  return {
    stepsPerSecond: 20,
    sitDown(slug, seats) {
      const table: Tab[] = [];
      for (const seat of seats) table.push(openTab(slug, seat, table));
      return table.map((tab) => player(tab, table));
    },
    isSettled: () => steps.unseen() === 0 && drops.unseen() === 0 && unanswered === 0,
    dropsAccepted: () => accepted,
    takeMeasures() {
      const measures = {
        counts: { moves, moves_unseen: steps.unseen(), drops: dropped, drops_unseen: drops.unseen(), drops_refused: refused, drops_unanswered: unanswered },
        latencies: { fan_out: steps.take(), drop_fan_out: drops.take(), drop_ack: acknowledged },
      };
      moves = dropped = refused = 0;
      acknowledged = [];
      return measures;
    },
  };
}
