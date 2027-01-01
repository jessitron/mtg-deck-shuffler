import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { it } from "vitest";
import { testCardSeedUrl } from "../../../src/server/testSeedRoute";
import { createHarnessTracing, isTelemetryConfigured } from "../../harness-telemetry/harnessTracing";
import type { SpanNode } from "../../harness-telemetry/spanPlan";
import { cardPlayedEvent, seatJoinedEvent } from "./events";
import type { LoadDriver, LoadPlayer } from "./loadDriver";
import { startLoadSpine } from "./loadSpine";
import { sharedTabletopDriver } from "./sharedTabletopPlayers";
import { tldrawDriver } from "./tldrawPlayers";
import { sleep, until } from "./waiting";

/**
 * What the sync server can carry. One server process, one driver process with every player in
 * it, on one machine. Each phase prints a line and becomes a span.
 */
const DRIVERS: Record<string, (serverUrl: string) => LoadDriver> = { tldraw: tldrawDriver, "shared-tabletop": sharedTabletopDriver };
const SYNC = process.env.LOAD_SYNC!;
const SERVER = process.env.LOAD_SERVER_URL!;
const PID = Number(process.env.LOAD_SERVER_PID);
const PLAYERS = 4;
/** Table counts to try, each on top of the tables before. */
const STEPS = (process.env.LOAD_TABLES ?? "1,5,10,20,40").split(",").map(Number);
const PHASE_MS = Number(process.env.LOAD_PHASE_MS ?? 10_000);
/** Each player drags for a second in every three. */
const DRAG_MS = 1_000;
const REST_MS = 2_000;
const CARDS_IN_A_HAND = 7;
const DEAL_EVERY_MS = 100;

const round = (n: number, digits = 1) => Number(n.toFixed(digits));
const percentile = (values: readonly number[], p: number) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]) : NaN;
};
const percentiles = (name: string, values: readonly number[]) => ({
  [`load.${name}.p50_ms`]: percentile(values, 0.5),
  [`load.${name}.p99_ms`]: percentile(values, 0.99),
});

/** The server process's CPU so far, and its memory now. */
function serverUse(): { cpuMs: number; rssMb: number } {
  const [time, rss] = execFileSync("ps", ["-o", "time=,rss=", "-p", String(PID)]).toString().trim().split(/\s+/);
  const cpuMs = time.split(":").reduce((total, part) => total * 60 + Number(part), 0) * 1000;
  return { cpuMs, rssMb: Number(rss) / 1024 };
}

const post = async (path: string, body: unknown) => {
  const res = await fetch(`${SERVER}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
};

interface LoadTable {
  slug: string;
  /** The seat whose hand is played in an arrivals phase. */
  dealtTo: string;
  players: LoadPlayer[];
}

it("load", async () => {
  const driver = DRIVERS[SYNC](SERVER);
  const spine = await startLoadSpine(Number(process.env.LOAD_SPINE_PORT));
  /** The Spine can hear of a drop before the player does. */
  const unheard = () => Math.max(0, driver.dropsAccepted() - spine.heard());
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
      "load.spine.unheard": unheard(),
      "load.server.cpu_percent": round((100 * (after.cpuMs - before.cpuMs)) / (endTimeMs - startTimeMs)),
      "load.server.rss_mb": round(after.rssMb),
      /** High means the driver is the bottleneck, and the latencies say more about it than the server. */
      "load.driver.loop_delay_p99_ms": round(loop.percentile(99) / 1e6),
      ...("load.moves" in measured ? { "load.server.cpu_ms_per_move": round((after.cpuMs - before.cpuMs) / measured["load.moves"], 3) } : {}),
    };
    phases.push({ name: `load ${name}`, startTimeMs, endTimeMs, attributes, children: [] });
    process.stdout.write(`${name}: ${Object.entries(attributes).map(([k, v]) => `${k.replace("load.", "")}=${v}`).join(" ")}\n`);
  }

  const tables: LoadTable[] = [];
  const everyone = () => tables.flatMap((t) => t.players);

  async function sitDown(): Promise<LoadTable> {
    const slug = `load-${randomUUID().slice(0, 8)}`;
    const seats = Array.from({ length: PLAYERS }, (_, i) => ({ seatId: `seat-${i}`, card: randomUUID() }));
    for (const { seatId } of seats) await post(`/api/tables/${slug}/events`, seatJoinedEvent(slug, seatId));
    for (const { seatId, card } of seats) await post(testCardSeedUrl(slug), cardPlayedEvent(slug, seatId, card));
    const players = driver.sitDown(slug, seats);
    const ready = () => players.every((p) => p.isOnline() && seats.every(({ card }) => p.shows(card)));
    if (!(await until(ready, 10_000))) throw new Error(`${slug} never came online`);
    return { slug, dealtTo: seats[0].seatId, players };
  }

  async function drags() {
    driver.takeMeasures();
    const start = performance.now();
    const timers = everyone().map((p) => {
      const offset = Math.random() * (DRAG_MS + REST_MS);
      return setInterval(() => {
        const elapsed = performance.now() - start;
        const sincePickup = (elapsed + offset) % (DRAG_MS + REST_MS);
        if (sincePickup < DRAG_MS && elapsed - sincePickup < PHASE_MS) p.step();
        else p.letGo();
      }, 1_000 / driver.stepsPerSecond);
    });
    let mostUnheard = 0;
    const watchingTheSpine = setInterval(() => (mostUnheard = Math.max(mostUnheard, unheard())), 20);
    /** A drag begun in the phase goes on to its end. */
    await sleep(PHASE_MS + DRAG_MS + 100);
    timers.forEach(clearInterval);
    await until(() => driver.isSettled() && unheard() === 0, 10_000);
    clearInterval(watchingTheSpine);
    const { counts, latencies } = driver.takeMeasures();
    return {
      "load.steps_per_second": driver.stepsPerSecond,
      ...Object.fromEntries(Object.entries(counts).map(([name, n]) => [`load.${name}`, n])),
      ...Object.assign({}, ...Object.entries(latencies).map(([name, ms]) => percentiles(name, ms))),
      "load.spine.unheard_max": mostUnheard,
    };
  }

  /** Every table's first seat plays a hand, a card at each tick: how long until all its players show it. The ticks keep time by the clock, or a faster server would get the cards faster too. */
  async function arrivals() {
    const shown: number[] = [];
    const start = performance.now();
    await Promise.all(
      tables.map(async (t) => {
        for (let i = 0; i < CARDS_IN_A_HAND; i++) {
          await sleep(start + i * DEAL_EVERY_MS - performance.now());
          const instanceId = randomUUID();
          const at = performance.now();
          await post(testCardSeedUrl(t.slug), cardPlayedEvent(t.slug, t.dealtTo, instanceId));
          const seen = await until(() => t.players.every((p) => p.shows(instanceId)), 10_000);
          shown.push(seen ? performance.now() - at : Infinity);
        }
      })
    );
    return { "load.arrivals": shown.length, ...percentiles("arrival", shown) };
  }

  /** A deploy: every connection drops, and every tab dials again within two seconds. */
  async function reconnectStorm() {
    return percentiles("reconnect", await Promise.all(everyone().map((p) => p.dropAndRedial())));
  }

  try {
    const empty = serverUse();
    for (const count of STEPS) {
      while (tables.length < count) tables.push(await sitDown());
      await sleep(1_000);
      await phase("drags", count, drags);
      await phase("arrivals", count, arrivals);
      await phase("reconnect storm", count, reconnectStorm);
      if (!(await until(() => everyone().every((p) => p.isOnline()), 30_000))) throw new Error("someone never came back");
    }
    await phase("everyone leaves", tables.length, async () => {
      const full = serverUse();
      everyone().forEach((p) => p.leave());
      await sleep(20_000);
      return { "load.rss_mb_before_any_table": round(empty.rssMb), "load.rss_mb_with_every_table": round(full.rssMb) };
    });
  } finally {
    spine.stop();
    if (isTelemetryConfigured(process.env)) {
      const tracing = createHarnessTracing({ runAttributes: { "load.run.id": randomUUID(), "load.sync": SYNC }, serviceVersion: process.env.LOAD_GIT_SHA });
      tracing.emit({ name: "sync load run", startTimeMs: startedAt, endTimeMs: Date.now(), attributes: {}, children: phases });
      await tracing.flush(5_000);
    } else process.stdout.write("no telemetry configured: nothing sent to Honeycomb\n");
  }
});
