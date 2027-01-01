import { currentTraceparent } from "../observability";
import type { Caller, SharedTabletopNetwork } from "./tableClient";

/** The table's websocket. The address says who is dialing, for the server's connect span; a dial made inside a span carries that too, so the two join. */
export function browserNetwork(tableSlug: string): SharedTabletopNetwork {
  function address({ client, dial, seatId }: Caller): string {
    const { protocol, host } = window.location;
    const traceparent = currentTraceparent();
    const query = new URLSearchParams({ client, dial: String(dial), ...(seatId !== undefined ? { seat: seatId } : {}), ...(traceparent ? { traceparent } : {}) });
    return `${protocol === "https:" ? "wss" : "ws"}://${host}/tt/${encodeURIComponent(tableSlug)}/connect?${query}`;
  }
  return {
    dial({ opened, received, closed }, caller) {
      const socket = new WebSocket(address(caller));
      socket.addEventListener("open", opened);
      socket.addEventListener("message", ({ data }) => received(String(data)));
      socket.addEventListener("close", ({ code }) => closed(code));
      return {
        send(text) {
          if (socket.readyState === WebSocket.OPEN) socket.send(text);
        },
        hangUp: () => socket.close(),
      };
    },
  };
}
