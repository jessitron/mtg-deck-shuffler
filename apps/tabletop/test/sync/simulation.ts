import { mockUniqueId, restoreUniqueId } from "@tldraw/utils";
import { startSimulatedTime, type Batching, type SimulatedTime } from "./simulatedTime";

/**
 * One seeded run. While it lives, it owns the process-global sources of nondeterminism:
 * the clock, `Math.random`, and tldraw's `uniqueId`. Only one may run at a time.
 */
export interface Simulation {
  readonly seed: number;
  readonly batching: Batching;
  readonly time: SimulatedTime;
  readonly startedAt: number;
  /** The simulator's own seeded choices, a stream apart from the one behind Math.random. */
  choose(): number;
  /** How often tldraw (or anyone) drew from each seeded source during the run. */
  draws(): { random: number; ids: number };
  end(): void;
}

const ID_ALPHABET = "useandom-26T198340PX75pxJACKVERYMINDBUSHWOLF_GQZbfghjklqvwyzrict";

/** mulberry32: small, fast, good enough to stand in for Math.random. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function startSimulation({ seed, batching = "browser", stepsPerFrame }: { seed: number; batching?: Batching; stepsPerFrame?: number }): Simulation {
  const random = seededRandom(seed);
  const counts = { random: 0, ids: 0 };

  const realRandom = Math.random;
  Math.random = () => {
    counts.random++;
    return random();
  };
  mockUniqueId((size = 21) => {
    counts.ids++;
    let id = "";
    for (let i = 0; i < size; i++) id += ID_ALPHABET[Math.floor(random() * 64)];
    return id;
  });
  const time = startSimulatedTime({ batching, stepsPerFrame });

  return {
    seed,
    batching,
    time,
    startedAt: time.now(),
    choose: seededRandom(seed ^ 0x5eed5eed),
    draws: () => ({ ...counts }),
    end() {
      time.stop();
      restoreUniqueId();
      Math.random = realRandom;
    },
  };
}
