import { WebSocket } from "ws";
import type { ClientNetwork, Connection } from "./network";

/** The network the simulated one stands in for: ws connections to a running Tabletop server. */
export function realNetwork(serverUrl: string, slug: string): ClientNetwork {
  let nextId = 1;
  return {
    dial(client, tabId, clientEnd) {
      const ws = new WebSocket(`${serverUrl.replace(/^http/, "ws")}/connect/${slug}?sessionId=${tabId}`);
      let closed = false;
      ws.on("open", () => closed || clientEnd.opened());
      ws.on("message", (data) => closed || clientEnd.received(data.toString()));
      ws.on("close", (code, reason) => {
        if (closed) return;
        closed = true;
        clientEnd.closed(code, reason.toString());
      });
      // A refused dial reports an error, then a close; the close is what the client acts on.
      ws.on("error", () => {});
      const connection: Connection = {
        id: nextId++,
        client,
        tabId,
        sessionId: "",
        send: (text) => {
          if (ws.readyState === WebSocket.OPEN) ws.send(text);
        },
        hangUp() {
          closed = true;
          ws.close();
        },
        isClosedByClient: () => closed,
        inFlight: () => 0,
      };
      return connection;
    },
  };
}
