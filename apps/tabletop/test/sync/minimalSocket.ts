import { WebSocketMinimal } from "@tldraw/sync-core";

type SocketEvent = "message" | "close" | "error";

/**
 * The least a SyncTable needs from a socket: it records what the table sends, and the test
 * plays the client's side by hand. No network, no peer.
 */
export class MinimalSocket implements WebSocketMinimal {
  readyState = 1;
  readonly sent: unknown[] = [];
  closeCalls = 0;
  private listeners = new Map<SocketEvent, Set<(event: any) => void>>();

  addEventListener(type: SocketEvent, listener: (event: any) => void) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(listener);
  }

  removeEventListener(type: SocketEvent, listener: (event: any) => void) {
    this.listeners.get(type)?.delete(listener);
  }

  send(data: string) {
    this.sent.push(JSON.parse(data));
  }

  /** The table closing the socket. Doesn't echo a close event back. */
  close() {
    this.closeCalls++;
    this.readyState = 3;
  }

  /** The client sends a message. */
  say(message: object) {
    this.emit("message", { data: JSON.stringify(message) });
  }

  /** The client goes away. */
  hangUp() {
    this.readyState = 3;
    this.emit("close", {});
  }

  private emit(type: SocketEvent, event: unknown) {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event);
  }
}
