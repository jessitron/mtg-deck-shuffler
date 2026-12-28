import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import http from "node:http";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { it } from "vitest";
import { createHarnessTracing, isTelemetryConfigured } from "../../harness-telemetry/harnessTracing";
import type { SpanNode } from "../../harness-telemetry/spanPlan";
import { cardPlayedEvent, seatJoinedEvent } from "./events";
import { isOnline, LoadDriver, type LoadTable } from "./players";

/**
 * What the sync server can carry. One server process, one driver process with every player in
 * it, on one machine. Each phase prints a line and becomes a span.
 */
const SERVER = process.env.LOAD_SERVER_URL!;
const PID = Number(process.env.LOAD_SERVER_PID);
const PLAYERS = 4;
/** Table counts to try, each on top of the tables before. */
const STEPS = (process.env.LOAD_TABLES ?? "1,5,10,20,40").split(",").map(Number);
const PHASE_MS = Number(process.env.LOAD_PHASE_MS ?? 10_000);
/** A browser sends at most 30 pushes a second. */
const MOVE_EVERY_MS = 1000 / 30;
/** Each player drags for a second in every three. */
const DRAG_MS = 1_000;
const REST_MS = 2_000;
const CARDS_IN_A_BURST = 7;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const round = (n: number, digits = 1) => Number(n.toFixed(digits));
const percentile = (values: number[], p: number) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]) : NaN;
};

/** The server process's CPU so far, and its memory now. */
function serverUse(): { cpuMs: number; rssMb: number } {
  const [time, rss] = execFileSync("ps", ["-o", "time=,rss=", "-p", String(PID)]).toString().trim().split(/\s+/);
  const cpuMs = time.split(":").reduce((total, part) => total * 60 + Number(part), 0) * 1000;
  return { cpuMs, rssMb: Number(rss) / 1024 };
}

async function until(condition: () => boolean, limitMs: number): Promise<boolean> {
  const deadline = performance.now() + limitMs;
  while (!condition()) {
    if (performance.now() > deadline) return false;
    await sleep(5);
  }
  return true;
}

/** A Spine that keeps every stream open and says nothing, so no table retries its subscription. */
async function startQuietSpine() {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.flushHeaders();
  });
  await new Promise<void>((resolve) => server.listen(Number(process.env.LOAD_SPINE_PORT), resolve));
  return () => {
    server.closeAllConnections();
    server.close();
  };
}

const post = async (path: string, body: unknown) => {
  const res = await fetch(`${SERVER}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
};

it("load", async () => {
  const phases: SpanNode[] = [];
  const startedAt = Date.now();

  async function phase(name: string, tables: number, run: () => Promise<Record<string, number>>) {
    const loop = monitorEventLoopDelay({ resolution: 5 });
    loop.enable();
    const before = serverUse();
    const startTimeMs = Date.now();
    const measured = await run();
    const endTimeMs = Date.now();
    const after = serverUse();
    loop.disable();
    const attributes = {
      "load.tables": tables,
      "load.players": tables * PLAYERS,
      ...measured,
      "load.server.cpu_percent": round((100 * (after.cpuMs - before.cpuMs)) / (endTimeMs - startTimeMs)),
      "load.server.rss_mb": round(after.rssMb),
      /** High means the driver is the bottleneck, and the latencies say more about it than the server. */
      "load.driver.loop_delay_p99_ms": round(loop.percentile(99) / 1e6),
      ...("load.moves" in measured ? { "load.server.cpu_ms_per_move": round((after.cpuMs - before.cpuMs) / measured["load.moves"], 3) } : {}),
    };
    phases.push({ name: `load ${name}`, startTimeMs, endTimeMs, attributes, children: [] });
    process.stdout.write(`${name}: ${Object.entries(attributes).map(([k, v]) => `${k.replace("load.", "")}=${v}`).join(" ")}\n`);
  }

  const stopSpine = await startQuietSpine();
  const driver = new LoadDriver(SERVER);
  const tables: LoadTable[] = [];
  const everyone = () => tables.flatMap((t) => t.players);
  const allOnline = () => everyone().every(isOnline);

  async function drags() {
    driver.takeLatencies();
    const movesBefore = driver.moves;
    const start = performance.now();
    const timers = tables.flatMap((t) =>
      t.players.map((p) => {
        const offset = Math.random() * (DRAG_MS + REST_MS);
        return setInterval(() => {
          if ((performance.now() - start + offset) % (DRAG_MS + REST_MS) < DRAG_MS) driver.move(t, p);
        }, MOVE_EVERY_MS);
      })
    );
    await sleep(PHASE_MS);
    timers.forEach(clearInterval);
    await until(() => driver.unseenMoves() === 0, 10_000);
    const unseen = driver.unseenMoves();
    const { fanOut, acknowledged } = driver.takeLatencies();
    return {
      "load.moves": driver.moves - movesBefore,
      "load.moves_unseen": unseen,
      "load.fan_out.p50_ms": percentile(fanOut, 0.5),
      "load.fan_out.p99_ms": percentile(fanOut, 0.99),
      "load.ack.p50_ms": percentile(acknowledged, 0.5),
      "load.ack.p99_ms": percentile(acknowledged, 0.99),
    };
  }

  /** Every table's first seat plays a hand at once: how long until all its players show each card. */
  async function arrivals() {
    const shown: number[] = [];
    await Promise.all(
      tables.map(async (t) => {
        for (let i = 0; i < CARDS_IN_A_BURST; i++) {
          const instanceId = randomUUID();
          const at = performance.now();
          await post(`/test/tables/${t.slug}/cards`, cardPlayedEvent(t.slug, instanceId));
          const seen = await until(() => t.players.every((p) => p.client.store.has(`shape:card-${instanceId}` as never)), 10_000);
          shown.push(seen ? performance.now() - at : Infinity);
        }
      })
    );
    return { "load.arrivals": shown.length, "load.arrival.p50_ms": percentile(shown, 0.5), "load.arrival.p99_ms": percentile(shown, 0.99) };
  }

  /** A deploy: every connection drops, and every tab dials again within two seconds. */
  async function reconnectStorm() {
    for (const p of everyone()) p.endpoint.goAway();
    await sleep(500);
    const back: number[] = [];
    await Promise.all(
      everyone().map(async (p) => {
        await sleep(Math.random() * 2_000);
        const at = performance.now();
        p.endpoint.comeBack();
        back.push((await until(() => isOnline(p), 30_000)) ? performance.now() - at : Infinity);
      })
    );
    return { "load.reconnect.p50_ms": percentile(back, 0.5), "load.reconnect.p99_ms": percentile(back, 0.99) };
  }

  try {
    const empty = serverUse();
    for (const count of STEPS) {
      while (tables.length < count) {
        const slug = `load-${randomUUID().slice(0, 8)}`;
        await post(`/api/tables/${slug}/events`, seatJoinedEvent(slug));
        const table = driver.sitDown(slug, PLAYERS);
        tables.push(table);
        if (!(await until(() => table.players.every(isOnline), 10_000))) throw new Error(`${slug} never came online`);
        driver.putCards(table);
      }
      await sleep(1_000);
      await phase("drags", count, drags);
      await phase("arrivals", count, arrivals);
      await phase("reconnect storm", count, reconnectStorm);
      if (!(await until(allOnline, 30_000))) throw new Error("someone never came back");
    }
    await phase("everyone leaves", tables.length, async () => {
      const full = serverUse();
      for (const t of tables) driver.leave(t);
      await sleep(20_000);
      return { "load.rss_mb_before_any_table": round(empty.rssMb), "load.rss_mb_with_every_table": round(full.rssMb) };
    });
  } finally {
    stopSpine();
    if (isTelemetryConfigured(process.env)) {
      const tracing = createHarnessTracing({ runAttributes: { "load.run.id": randomUUID() }, serviceVersion: process.env.LOAD_GIT_SHA });
      tracing.emit({ name: "sync load run", startTimeMs: startedAt, endTimeMs: Date.now(), attributes: { "load.sync": "tldraw" }, children: phases });
      await tracing.flush(5_000);
    } else process.stdout.write("no telemetry configured: nothing sent to Honeycomb\n");
  }
});
