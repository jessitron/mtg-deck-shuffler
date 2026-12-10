// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { playOpeningCards } from "./domainCommands";
import type { Frame } from "./network";
import { adjustLife, clickCard, dragAlong, letGo, pickUp, pointAt, selectArea, undo } from "./playerActions";
import type { Batching } from "./simulatedTime";
import { startSimulatedTable } from "./simulatedTable";
import { startSimulation } from "./simulation";
import { cardPlayed, lifeCounterId, playedCardId, setTheTable } from "./tableSetting";

/** ann at an Editor, bo headless: a drag with a card arriving mid-drag, a tap, life, a selection, an undo, and 12 s of pings. */
async function play(seed: number, batching: Batching): Promise<{ frames: Frame[]; startedAt: number; converged: boolean }> {
  const sim = startSimulation({ seed, batching });
  const frames: Frame[] = [];
  const table = startSimulatedTable(sim, { frameLog: frames });
  try {
    table.join("ann", "editor");
    table.join("bo");
    table.quiesce();
    await table.writeOnServer(setTheTable(2));
    await playOpeningCards(table);
    table.quiesce();
    const ann = table.editorClient("ann");
    const frame = () => table.advance(16);

    table.movePointer("bo", 10, 10);
    pickUp(ann, playedCardId(0, 0));
    dragAlong(ann, [{ x: 40, y: -30 }, { x: 60, y: 10 }, { x: 20, y: 80 }], frame);
    await table.writeOnServer([cardPlayed(table.syncTable.records(), 1, 2)]);
    dragAlong(ann, [{ x: -50, y: 40 }, { x: 30, y: 30 }], frame);
    letGo(ann);
    table.advance(200);
    clickCard(ann, playedCardId(1, 0));
    adjustLife(ann, lifeCounterId(1), -4);
    pointAt(ann, { x: 300, y: -200 });
    selectArea(ann, { x: -600, y: -600 }, { x: 600, y: 600 });
    table.advance(500);
    undo(ann);
    table.advance(12_000);
    return { frames: frames.map((f) => sinceStart(f, sim.startedAt)), startedAt: sim.startedAt, converged: table.quiesce() && table.divergence().length === 0 && table.model.violations().length === 0 };
  } finally {
    table.end();
    sim.end();
  }
}

/**
 * The Editor stamps presence with the time of the user's last activity. Each run starts later on
 * the never-rewinding clock, so frames compare with clock readings taken from the run's start.
 */
function sinceStart(frame: Frame, startedAt: number): Frame {
  const text = JSON.stringify(JSON.parse(frame.text), (_key, v) => (typeof v === "number" && v >= startedAt ? `t+${v - startedAt}` : v));
  return { ...frame, text };
}

function firstDivergence(left: Frame[], right: Frame[]) {
  const n = Math.max(left.length, right.length);
  for (let i = 0; i < n; i++) {
    if (JSON.stringify(left[i]) !== JSON.stringify(right[i])) return { index: i, left: left[i], right: right[i] };
  }
  return undefined;
}

describe.each<Batching>(["browser", "test"])("an Editor client vs itself, %s batching", (batching) => {
  it("replays every frame on one seed", async () => {
    const first = await play(42, batching);
    const second = await play(42, batching);

    expect(first.converged).toBe(true);
    expect(second.startedAt).toBeGreaterThan(first.startedAt);
    expect(first.frames.filter((f) => f.sessionId.startsWith("ann") && f.direction === "client→server").length).toBeGreaterThan(3);
    expect(firstDivergence(first.frames, second.frames)).toBeUndefined();
  });

  it("changes the frames when the seed changes", async () => {
    const first = await play(42, batching);
    const other = await play(43, batching);

    expect(firstDivergence(first.frames, other.frames)).toBeDefined();
  });
});
