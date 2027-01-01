import { OpenSpineStream, SpineStreamGateway, SpineStreamHandlers } from "./HttpSpineStreamGateway.js";

/**
 * A scriptable in-memory double for one Spine SSE connection attempt — no socket, no HTTP.
 * It fakes the *transport*, so it stands where a gateway stands, not where a port does.
 * Tests drive it directly: `openStream()` records the attempt, then `emitFrame()`/
 * `catchUp()`/`endStream()`/`dropConnection()` trigger exactly one of the four `SpineStreamHandlers`
 * outcomes for whichever attempt is currently live.
 */
export class FakeSpineStreamGateway implements SpineStreamGateway {
  readonly openCalls: Array<{ tableId: string; lastEventId: number }> = [];
  private live?: SpineStreamHandlers;

  openStream(tableId: string, lastEventId: number, handlers: SpineStreamHandlers): OpenSpineStream {
    this.openCalls.push({ tableId, lastEventId });
    this.live = handlers;
    return {
      close: (): void => {
        if (this.live === handlers) this.live = undefined;
      },
    };
  }

  /** The most recent attempt's `lastEventId`, or `undefined` if `openStream()` hasn't been called yet. */
  lastOpenLastEventId(): number | undefined {
    return this.openCalls[this.openCalls.length - 1]?.lastEventId;
  }

  /** The replay is over: frames from here on are live. */
  catchUp(): void {
    this.live?.onCaughtUp();
  }

  emitFrame(event: unknown): void {
    this.live?.onFrame({ event });
  }

  endStream(): void {
    const handlers = this.live;
    this.live = undefined;
    handlers?.onEnd();
  }

  dropConnection(error: Error = new Error("fake spine connection dropped")): void {
    const handlers = this.live;
    this.live = undefined;
    handlers?.onDrop(error);
  }
}
