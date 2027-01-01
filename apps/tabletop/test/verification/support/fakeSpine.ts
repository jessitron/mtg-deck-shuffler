import http from "node:http";

/**
 * A minimal stand-in for the Spine's generic events endpoint, listening on the port of
 * `SPINE_URL` (the variable the Tabletop server reads; `verify.sh` sets it for both) for
 * the duration of a Playwright run. `verify.sh` starts the Tabletop server with no live
 * Spine to talk to; without this, any send-then-commit flow that awaits a real 2xx (the
 * library-portal swallow) can never complete in verification. Accepts every
 * `POST /tables/:tableId/events` with 201 — good enough for specs that only need "the
 * Spine confirmed." `GET` on the same path gives back what it heard, in order.
 */
let server: http.Server | undefined;

const spinePort = () => Number(new URL(process.env.SPINE_URL || "http://localhost:4600").port);

export function startFakeSpine(port = spinePort()): Promise<void> {
  const heard = new Map<string, unknown[]>();
  server = http.createServer((req, res) => {
    const path = req.url ?? "";
    if (req.method === "GET" && path.endsWith("/events")) {
      res.writeHead(200, { "content-type": "application/json" });
      return void res.end(JSON.stringify(heard.get(path) ?? []));
    }
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      if (raw) heard.set(path, [...(heard.get(path) ?? []), JSON.parse(raw)]);
      res.writeHead(201, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  return new Promise((resolve, reject) => {
    server!.once("error", reject);
    server!.listen(port, resolve);
  });
}

export function stopFakeSpine(): Promise<void> {
  return new Promise((resolve) => {
    if (!server) return resolve();
    server.close(() => resolve());
  });
}
