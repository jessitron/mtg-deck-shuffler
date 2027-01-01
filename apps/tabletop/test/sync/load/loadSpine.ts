import http from "node:http";

const HEARTBEAT_EVERY_MS = 15_000;

/** A Spine with no memory: it takes every event, and broadcasts it on its table's stream, as the real one does. */
export async function startLoadSpine(port: number) {
  const streams = new Map<string, Set<http.ServerResponse>>();
  const heard = new Set<string>();

  function openStream(table: string, res: http.ServerResponse) {
    const listening = streams.get(table) ?? new Set();
    streams.set(table, listening.add(res));
    res.writeHead(200, { "content-type": "text/event-stream" });
    const beat = () => res.write(": heartbeat\n\n");
    beat();
    const beating = setInterval(beat, HEARTBEAT_EVERY_MS);
    res.on("close", () => {
      clearInterval(beating);
      listening.delete(res);
    });
  }

  async function take(table: string, req: http.IncomingMessage, res: http.ServerResponse) {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const event = JSON.parse(Buffer.concat(chunks).toString());
    const isNew = !heard.has(event.id);
    heard.add(event.id);
    const stored = JSON.stringify({ ...event, seq: heard.size });
    res.writeHead(isNew ? 201 : 200, { "content-type": "application/json" }).end(stored);
    if (!isNew) return;
    const broadcast = JSON.stringify({ event: { ...event, seq: heard.size, traceparent: req.headers.traceparent } });
    for (const stream of streams.get(table) ?? []) stream.write(`data: ${broadcast}\n\n`);
  }

  const server = http.createServer((req, res) => {
    const [, table, stream] = req.url?.match(/^\/tables\/([^/]+)\/events(\/stream)?$/) ?? [];
    if (req.method === "GET" && stream) openStream(table, res);
    else if (req.method === "POST" && table && !stream) void take(table, req, res);
    else res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(port, resolve));
  return {
    /** How many events it has, each counted once. */
    heard: () => heard.size,
    stop() {
      server.closeAllConnections();
      server.close();
    },
  };
}
