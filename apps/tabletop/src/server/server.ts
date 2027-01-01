import express from "express";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer, type WebSocket } from "ws";
import { trace, context, propagation, SpanKind, type Attributes, type Span } from "@opentelemetry/api";
import { getOrCreateRoom, getRoomRegistry } from "./rooms.js";
import { slugifyTableName, tableNameFromSlug } from "../shared/slugify.js";
import { isName } from "../shared/sharedTabletop/protocol.js";
import { handleSeatJoined } from "./seatJoined.js";
import { handleCardReturned } from "./cardReturned.js";
import { handleDiagnostic } from "./diagnostic.js";
import { sharedTabletopFor, logWhatTheSpineHasNotHeard } from "./sharedTabletop/sharedTabletops.js";
import { handleTestCardSeed, handleTestCardRemoval } from "./testSeedRoute.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// dist/server/server.js → dist/client is a sibling
const CLIENT_DIR = path.resolve(__dirname, "../client");

const tracer = trace.getTracer("mtg-tabletop");

export function createApp() {
  const app = express();
  app.use(express.json());

  app.get("/health", (_req, res) => {
    res.json({ ok: true });
  });

  app.get("/otel-config.json", (_req, res) => {
    const collectorUrl = process.env.BROWSER_OTLP_TRACES_URL;
    if (collectorUrl) {
      res.json({ tracesUrl: collectorUrl, logsUrl: process.env.BROWSER_OTLP_LOGS_URL ?? null });
      return;
    }
    if (process.env.ALLOW_BROWSER_DIRECT_HONEYCOMB === "true" && process.env.HONEYCOMB_API_KEY) {
      res.json({
        tracesUrl: "https://api.honeycomb.io/v1/traces",
        logsUrl: "https://api.honeycomb.io/v1/logs",
        headers: { "x-honeycomb-team": process.env.HONEYCOMB_API_KEY },
      });
      return;
    }
    res.json({ tracesUrl: null, logsUrl: null });
  });

  // The seat-joined seam (JES-140) — SCAFFOLDING the Spine absorbs; see seatJoined.ts
  app.post("/api/tables/:tableName/events", handleSeatJoined);

  // The library-portal swallow's send leg (ticket 12) — see cardReturned.ts
  app.post("/api/tables/:tableName/cards/return", handleCardReturned);

  // The diagnostic button's server leg (ticket 01) — see diagnostic.ts
  app.post("/api/tables/:tableName/diagnostic", handleDiagnostic);

  // Test-only seam: lets Playwright/vitest seed a card without a live Spine. Never
  // mounted in production — card.played only arrives via the Spine SSE subscription.
  if (process.env.ENABLE_TEST_SEED_ROUTE === "true") {
    app.post("/test/tables/:tableName/cards", handleTestCardSeed);
    app.post("/test/tables/:tableName/cards/remove", handleTestCardRemoval);
  }

  // Static app (Vite build output)
  app.use(express.static(CLIENT_DIR));

  app.get("/", (_req, res) => {
    res.redirect(302, process.env.SHUFFLER_PUBLIC_URL || "https://mtg.jessitron.honeydemo.io");
  });

  // SPA fallback: /t/* renders the same app, and so does the shared tabletop that will replace it
  app.get(["/t/:tableSlug", "/tt/:tableSlug"], (_req, res) => {
    res.sendFile(path.join(CLIENT_DIR, "index.html"));
  });

  return app;
}

/**
 * Start the HTTP server with the tldraw-sync websocket upgrade at
 * /connect/:roomSlug. Trace context is accepted on the connection URL only
 * (`?traceparent=` — propagation belongs to the connection request; nothing
 * durable carries trace context). The shared tabletop that will replace tldraw connects at
 * /tt/:tableSlug/connect.
 */
export function startServer(port: number): Promise<http.Server> {
  const app = createApp();
  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  server.on("upgrade", (request, socket, head) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    const tabletop = url.pathname.match(/^\/tt\/([^/]+)\/connect$/);
    const match = tabletop ?? url.pathname.match(/^\/connect\/([^/]+)$/);
    const slug = match ? slugifyTableName(decodeURIComponent(match[1])) : "";
    if (!slug) {
      socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
      socket.destroy();
      return;
    }

    // Parent the connection span on the client's page span, if it sent one.
    const traceparent = url.searchParams.get("traceparent");
    const parentContext = traceparent ? propagation.extract(context.active(), { traceparent }) : context.active();

    context.with(parentContext, () => {
      tracer.startActiveSpan(
        "ws connect",
        { kind: SpanKind.SERVER, attributes: { "table.name": tableNameFromSlug(slug), "table.slug": slug } },
        (span) => {
          try {
            span.setAttribute("sync.kind", tabletop ? "shared-tabletop" : "tldraw");
            if (tabletop) {
              span.setAttributes(whoIsDialing(url.searchParams));
              return connectToSharedTabletop(slug, span, (connected) => wss.handleUpgrade(request, socket, head, connected));
            }
            // tldraw's client sends its tab id as ?sessionId=; it only labels the span. The table names the session.
            const tabId = url.searchParams.get("sessionId");
            if (tabId) span.setAttribute("tldraw.tab_id", tabId);
            const entry = getOrCreateRoom(slug);
            span.setAttribute("room.sessions_before", entry.syncTable.activeSessionCount());
            span.setAttribute("ws.upgraded", false);
            wss.handleUpgrade(request, socket, head, (ws) => {
              span.setAttributes({ "ws.upgraded": true, "sync.session_id": entry.syncTable.connect(ws) });
            });
          } finally {
            span.end();
          }
        }
      );
    });
  });

  return new Promise((resolve) => {
    server.listen(port, () => resolve(server));
  });
}

/** Labels for the connect span, which ends before the tab says hello. The table believes the hello. */
function whoIsDialing(query: URLSearchParams): Attributes {
  const [client, seat] = [query.get("client"), query.get("seat")];
  const dial = Number(query.get("dial"));
  return {
    ...(isName(client) ? { "sync.client_id": client } : {}),
    ...(Number.isSafeInteger(dial) && dial > 0 ? { "sync.dial": dial } : {}),
    ...(isName(seat) ? { "seat.id": seat } : {}),
  };
}

function connectToSharedTabletop(slug: string, span: Span, upgrade: (connected: (ws: WebSocket) => void) => void): void {
  const table = sharedTabletopFor(slug);
  span.setAttributes({
    "room.sessions_before": table.activeSessionCount(),
    // Above zero, this table may be in play on both pages, and they don't share moves.
    "room.tldraw_sessions": getRoomRegistry().get(slug)?.syncTable.activeSessionCount() ?? 0,
    "ws.upgraded": false,
  });
  upgrade((ws) => {
    span.setAttributes({ "ws.upgraded": true, "sync.session_id": table.connect(ws) });
  });
}

const PORT = Number(process.env.PORT ?? 5180);

// Only listen when run directly (tests import startServer instead)
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  // Ahead of tracing.ts, whose own handler stops the exporter and exits. Without it, a listener here would keep the server from stopping.
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    if (process.listenerCount(signal) > 0) process.prependListener(signal, logWhatTheSpineHasNotHeard);
  }
  startServer(PORT).then(() => {
    console.log(`Tabletop server running on http://localhost:${PORT}`);
  });
}
