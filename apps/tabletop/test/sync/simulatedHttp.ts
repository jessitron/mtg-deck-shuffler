import type { Request, Response as ExpressResponse } from "express";
import { SWALLOW_DURATION_MS } from "../../src/client/shapes/cardSwallow";
import { handleCardReturned } from "../../src/server/cardReturned";
import type { RecordingSpine } from "./recordingSpine";
import type { SimulatedTable, TableClient } from "./simulatedTable";
import { FRAME_MS } from "./simulatedTime";
import type { Simulation } from "./simulation";

/**
 * `fetch`, while a table runs: from a tab to the Tabletop server, and from the server to the
 * Spine, each hop on the simulated clock. The server's own handler answers the tab.
 *
 * A request belongs to one life of a tab. Reload it, and the answer never arrives anywhere, as
 * when a browser drops a page. Its network goes away, and the request fails.
 */
export interface SimulatedHttp {
  /** How long each hop takes, one way. */
  latency: { tabToServer: number; serverToSpine: number };
  /** Requests someone still waits on. */
  outstanding(): number;
  end(): void;
}

export type ReturnHandler = (req: Request, res: ExpressResponse) => Promise<void>;

export interface HttpOptions {
  slug: string;
  spine: RecordingSpine;
  /** Whose tab sends: the one player at an Editor. */
  player: string;
  /** What the harness wants to remember with a request a tab sends. */
  tagOf(body: any): unknown;
  /** The tab got a yes, for a request it sent with this tag. */
  onYes(body: any, tag: unknown): void;
  /** The server's answer to a returned card; the app's own by default. */
  returnHandler?: ReturnHandler;
}

/** sendCardReturned.ts gives up on the Spine after this. Its AbortSignal runs on the real clock, so the simulation keeps the time. */
const SPINE_TIMEOUT_MS = 5_000;

interface TabRequest {
  client: TableClient;
  sentAt: number;
  answer?: { status: number; body: unknown };
  succeed(status: number, body: unknown): void;
  fail(): void;
}

export function startSimulatedHttp(sim: Simulation, table: SimulatedTable, { slug, spine, player, tagOf, onYes, returnHandler = handleCardReturned }: HttpOptions): SimulatedHttp {
  const latency = { tabToServer: 0, serverToSpine: 0 };
  let due: Array<{ at: number; run(): void }> = [];
  let waiting: TabRequest[] = [];
  let serverCalls = 0;
  let ended = false;
  /** Set while the server handles a tab's request, until it calls the Spine: the handler gets there without awaiting. */
  let handling: unknown;

  const after = (ms: number, run: () => void) => due.push({ at: sim.time.now() + ms, run });
  const response = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

  function fromTheTab(url: string, body: any): Promise<Response> {
    return new Promise((resolve, reject) => {
      const fail = () => reject(new TypeError("Failed to fetch"));
      if (table.isAway(player)) return fail();
      const tag = tagOf(body);
      const succeed = (status: number, b: unknown) => {
        if (status === 200) onYes(body, tag);
        resolve(response(status, b));
      };
      const request: TabRequest = { client: table.client(player), sentAt: sim.time.now(), succeed, fail };
      waiting.push(request);
      after(latency.tabToServer, () => atTheServer(url, body, tag, (status, b) => after(latency.tabToServer, () => (request.answer = { status, body: b }))));
    });
  }

  function atTheServer(url: string, body: unknown, tag: unknown, answer: (status: number, body: unknown) => void) {
    if (url !== `/api/tables/${slug}/cards/return`) throw new Error(`the simulated Tabletop server has no route ${url}`);
    let status = 200;
    const res = {
      status(s: number) {
        status = s;
        return res;
      },
      json(b: unknown) {
        serverCalls--;
        answer(status, b);
        return res;
      },
    };
    serverCalls++;
    handling = tag;
    void returnHandler({ params: { tableName: slug }, body } as unknown as Request, res as unknown as ExpressResponse);
    handling = undefined;
  }

  function fromTheServer(body: unknown): Promise<Response> {
    const tag = handling;
    return new Promise((resolve, reject) => {
      const giveUp = () => reject(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
      const sentAt = sim.time.now();
      after(latency.serverToSpine, () => {
        if (spine.mood === "down") return reject(new TypeError("fetch failed"));
        const { status, body: b } = spine.receive(body, tag);
        const roundTrip = 2 * latency.serverToSpine;
        if (spine.mood === "answers get lost" || roundTrip > SPINE_TIMEOUT_MS) after(sentAt + SPINE_TIMEOUT_MS - sim.time.now(), giveUp);
        else after(latency.serverToSpine, () => resolve(response(status, b)));
      });
    });
  }

  function step() {
    if (ended) return;
    const now = sim.time.now();
    const ready = due.filter((d) => d.at <= now);
    due = due.filter((d) => d.at > now);
    for (const d of ready) d.run();

    waiting = waiting.filter((r) => {
      if (table.client(player) !== r.client) return false;
      if (table.isAway(player) && !r.answer) {
        r.fail();
        return false;
      }
      // The swallow acts once it has both the answer and its animation. Holding the answer until the
      // animation is over changes nothing for a live tab, and lets a reload drop both at once.
      if (!r.answer || now < r.sentAt + SWALLOW_DURATION_MS + FRAME_MS) return true;
      r.succeed(r.answer.status, r.answer.body);
      return false;
    });
  }
  sim.time.afterEachStep(step);

  const realFetch = globalThis.fetch;
  const realPath = window.location.pathname;
  window.history.replaceState(null, "", `/t/${slug}`);
  globalThis.fetch = ((url: string | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    return String(url).startsWith("/") ? fromTheTab(String(url), body) : fromTheServer(body);
  }) as typeof fetch;

  return {
    latency,
    outstanding: () => due.length + waiting.length + serverCalls,
    end() {
      ended = true;
      globalThis.fetch = realFetch;
      window.history.replaceState(null, "", realPath);
    },
  };
}
