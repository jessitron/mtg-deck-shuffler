import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { context, propagation, trace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { W3CTraceContextPropagator } from "@opentelemetry/core";
import { BasicTracerProvider, InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { WebSocket as WsWebSocket } from "ws";
import { browserNetwork } from "../src/client/sharedTabletop/browserNetwork";
import { startSharedTabletopClient, type SharedTabletopClient } from "../src/client/sharedTabletop/tableClient";
import { startServer } from "../src/server/server";
import { slugFor } from "./support/tableSlug";

const exporter = new InMemorySpanExporter();
let server: Server;
let host: string;
beforeAll(async () => {
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  trace.setGlobalTracerProvider(new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] }));
  propagation.setGlobalPropagator(new W3CTraceContextPropagator());
  server = await startServer(0);
  host = `localhost:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  trace.disable();
  propagation.disable();
  context.disable();
});
beforeEach(() => exporter.reset());

const connectSpans = () => exporter.getFinishedSpans().filter((s) => s.name === "ws connect");

/** Connects and says nothing, so all the server knows is the address. */
async function connectSpanFor(path: string) {
  const ws = new WsWebSocket(`ws://${host}${path}`);
  await new Promise((resolve, reject) => ws.on("open", resolve).on("error", reject));
  ws.terminate();
  const [span] = connectSpans();
  return span;
}

describe("the connect span says which tab it is, from the address alone", () => {
  const slug = slugFor("connect-span");

  it("client, dial and seat", async () => {
    const { attributes } = await connectSpanFor(`/tt/${slug}/connect?client=tab-1&dial=2&seat=ann-1`);
    expect(attributes).toMatchObject({ "sync.kind": "shared-tabletop", "sync.client_id": "tab-1", "sync.dial": 2, "seat.id": "ann-1", "ws.upgraded": true });
  });

  it.each(["", "?client=&dial=&seat=", "?dial=nonsense", "?dial=0", "?dial=-1", "?dial=1.5", `?client=${"x".repeat(201)}&seat=${"x".repeat(201)}`])("%s connects, and leaves off what it can't use", async (query) => {
    const { attributes } = await connectSpanFor(`/tt/${slug}/connect${query}`);
    expect(attributes["ws.upgraded"]).toBe(true);
    for (const name of ["sync.client_id", "sync.dial", "seat.id"]) expect(attributes).not.toHaveProperty([name]);
  });

  it("joins the trace in the address", async () => {
    const TRACE = "0af7651916cd43dd8448eb211c80319c";
    const span = await connectSpanFor(`/tt/${slug}/connect?client=tab-1&dial=1&traceparent=00-${TRACE}-b7ad6b7169203331-01`);
    expect(span.spanContext().traceId).toBe(TRACE);
    expect(span.attributes["sync.client_id"]).toBe("tab-1");
  });

  it("tldraw's tab keeps its own name", async () => {
    const { attributes } = await connectSpanFor(`/connect/${slug}?sessionId=tl-1&client=tab-1`);
    expect(attributes).toMatchObject({ "sync.kind": "tldraw", "tldraw.tab_id": "tl-1" });
    expect(attributes).not.toHaveProperty(["sync.client_id"]);
  });
});

describe("a page's own connections", () => {
  let sockets: WsWebSocket[] = [];
  let client: SharedTabletopClient | undefined;
  beforeEach(() => {
    sockets = [];
    vi.stubGlobal("window", { location: { protocol: "http:", host } });
    vi.stubGlobal(
      "WebSocket",
      class extends WsWebSocket {
        constructor(url: string) {
          super(url);
          sockets.push(this);
        }
      }
    );
  });
  afterEach(() => {
    client?.close();
    vi.unstubAllGlobals();
  });

  it("a reconnect's span names the same tab, one dial later", async () => {
    const slug = slugFor("reconnect-span");
    const here = (isConnected: boolean) => vi.waitFor(() => expect(client!.isConnected()).toBe(isConnected), 5_000);
    client = startSharedTabletopClient({ network: browserNetwork(slug), seatId: "ann-1", newId: () => "tab-7" });
    await here(true);
    sockets[0].terminate();
    await here(false);
    await here(true);

    const said = connectSpans().map(({ attributes: a }) => [a["sync.client_id"], a["sync.dial"], a["seat.id"]]);
    expect(said).toEqual([["tab-7", 1, "ann-1"], ["tab-7", 2, "ann-1"]]);
    expect(new Set(connectSpans().map((s) => s.attributes["sync.session_id"])).size).toBe(2);
    expect(connectSpans()[1].parentSpanContext).toBeUndefined();
  }, 10_000);

  it("a visitor's has no seat", async () => {
    client = startSharedTabletopClient({ network: browserNetwork(slugFor("visitor-span")), newId: () => "tab-8" });
    await vi.waitFor(() => expect(client!.isConnected()).toBe(true));
    expect(connectSpans()[0].attributes["sync.client_id"]).toBe("tab-8");
    expect(connectSpans()[0].attributes).not.toHaveProperty(["seat.id"]);
  });
});
