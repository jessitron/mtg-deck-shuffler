import { currentTraceparent } from "../observability";
import type { SharedTabletopNetwork } from "./tableClient";

/** The table's websocket. A dial made inside a span carries it, so the server's connect span joins that trace. */
export function browserNetwork(tableSlug: string): SharedTabletopNetwork {
  function address(): string {
    const { protocol, host } = window.location;
    const traceparent = currentTraceparent();
    return `${protocol === "https:" ? "wss" : "ws"}://${host}/tt/${encodeURIComponent(tableSlug)}/connect${traceparent ? `?traceparent=${traceparent}` : ""}`;
  }
  return {
    dial({ opened, received, closed }) {
      const socket = new WebSocket(address());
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
