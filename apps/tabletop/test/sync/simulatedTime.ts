import { vi } from "vitest";

/**
 * How tldraw batches outgoing changes.
 * - `browser`: one push per animation frame, as a real client sends.
 * - `test`: tldraw's own test mode (NODE_ENV=test), one push per store change.
 */
export type Batching = "browser" | "test";

export const FRAME_MS = 16;
const SETTLE_FRAMES = 3;

export interface SimulatedTime {
  readonly batching: Batching;
  now(): number;
  /** Runs after every frame-sized step of `advance`, e.g. to deliver frames. */
  afterEachStep(fn: () => void): void;
  /**
   * A timer callback threw. A browser reports it and carries on; so does the simulation once
   * someone listens. With no listener, `advance` throws it.
   */
  onUncaughtError(fn: (error: unknown) => void): void;
  /** Moves the clock forward in frame-sized steps or smaller. One big jump would starve tldraw's health checks. */
  advance(ms: number): void;
  stop(): void;
}

// tldraw's module-level FpsScheduler remembers its last flush time, so the clock must never
// rewind within a worker: each run starts where the previous one stopped.
let resumeAt = Date.UTC(2100, 0, 1);

type RafGlobals = {
  requestAnimationFrame?: unknown;
  cancelAnimationFrame?: unknown;
  __FORCE_RAF_IN_TESTS__?: boolean;
};

/**
 * `stepsPerFrame` above 1 lets the network deliver between animation frames, as a browser handles
 * a ws message between a pointer move and the frame that flushes it.
 */
export function startSimulatedTime({ batching = "browser", stepsPerFrame = 1 }: { batching?: Batching; stepsPerFrame?: number } = {}): SimulatedTime {
  const stepMs = FRAME_MS / stepsPerFrame;
  const g = globalThis as RafGlobals;
  const stubbedRaf = batching === "browser" && g.requestAnimationFrame === undefined;
  if (batching === "browser") {
    g.__FORCE_RAF_IN_TESTS__ = true;
    if (stubbedRaf) {
      g.requestAnimationFrame = () => 0;
      g.cancelAnimationFrame = () => {};
    }
  }
  vi.useFakeTimers({
    now: resumeAt,
    toFake: [
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
      "Date",
      // Under jsdom the Editor ticks on animation frames: those run on the simulated clock too.
      ...(batching === "browser" || g.requestAnimationFrame !== undefined ? (["requestAnimationFrame", "cancelAnimationFrame"] as const) : []),
    ],
  });

  const steps: Array<() => void> = [];
  const uncaught: Array<(error: unknown) => void> = [];
  return {
    batching,
    now: () => Date.now(),
    afterEachStep(fn) {
      steps.push(fn);
    },
    onUncaughtError(fn) {
      uncaught.push(fn);
    },
    advance(ms) {
      for (let elapsed = 0; elapsed < ms; elapsed += stepMs) {
        try {
          // The fake clock runs every due timer, then rethrows the first error.
          vi.advanceTimersByTime(Math.min(stepMs, ms - elapsed));
        } catch (error) {
          if (uncaught.length === 0) throw error;
          for (const fn of uncaught) fn(error);
        }
        for (const step of steps) step();
      }
    },
    stop() {
      // tldraw's module-level scheduler skips work while it waits on a frame; a frame left
      // pending when the fake clock goes away never fires, and the next run would stall.
      vi.advanceTimersByTime(SETTLE_FRAMES * FRAME_MS);
      resumeAt = Date.now();
      vi.useRealTimers();
      if (stubbedRaf) {
        delete g.requestAnimationFrame;
        delete g.cancelAnimationFrame;
      }
      delete g.__FORCE_RAF_IN_TESTS__;
    },
  };
}
