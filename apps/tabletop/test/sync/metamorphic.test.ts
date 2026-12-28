import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { bothWaysAlike, differences, disconnect, duplicate, links, plainNames, play, playOps, renamedNames, type Fault, type Playing, type PlayOp } from "./metamorphic";
import type { Batching } from "./simulatedTime";
import { imageShapeId } from "./tldrawFaces";

/**
 * Each run plays a game twice. `SYNC_SEEDS` scales these, as it does the other property tests;
 * `SYNC_STATS` prints how often a relation set a pinned difference aside.
 */
const RUNS = Math.max(1, Math.round(Number(process.env.SYNC_SEEDS ?? 400) / 4));
const seed = fc.integer();
const withFault = (fault: fc.Arbitrary<Fault>) => playOps.chain((ops) => fc.tuple(fc.constant(ops), fc.record({ at: fc.integer({ min: 0, max: ops.length }), fault })));

describe.each<Batching>(["browser", "test"])("one game, played two ways, ends at one table, %s batching", (batching) => {
  async function check(label: string, property: (setAside: (pinned: string[]) => void) => fc.IAsyncProperty<any>) {
    let runs = 0;
    let pinned = 0;
    await fc.assert(
      property((p) => {
        runs++;
        if (p.length) pinned++;
      }),
      { numRuns: RUNS }
    );
    if (process.env.SYNC_STATS) process.stderr.write(`[metamorphic: ${label}, ${batching}] ${JSON.stringify({ runs, setAsidePinned: pinned })}\n`);
  }

  it("under different latencies and seeds", () =>
    check("latencies and seeds", (setAside) =>
      fc.asyncProperty(playOps, seed, seed, links, async (ops, a, b, l) =>
        setAside(await bothWaysAlike(ops, { seed: a, batching, naming: plainNames }, { seed: b, batching, naming: plainNames, links: l }))
      )
    ), 300_000);

  it("with a disconnect and reconnect inserted", () =>
    check("disconnect", (setAside) =>
      fc.asyncProperty(withFault(disconnect), seed, links, async ([ops, fault], s, l) =>
        setAside(await bothWaysAlike(ops, { seed: s, batching, naming: plainNames, links: l }, { seed: s, batching, naming: plainNames, links: l, fault }))
      )
    ), 300_000);

  it("with a frame duplicated", () =>
    check("duplicate", (setAside) =>
      fc.asyncProperty(withFault(duplicate), seed, links, async ([ops, fault], s, l) =>
        setAside(await bothWaysAlike(ops, { seed: s, batching, naming: plainNames, links: l }, { seed: s, batching, naming: plainNames, links: l, fault }))
      )
    ), 300_000);

  it("with every card and image renamed", () =>
    check("renamed", (setAside) =>
      fc.asyncProperty(playOps, seed, links, async (ops, s, l) =>
        setAside(await bothWaysAlike(ops, { seed: s, batching, naming: plainNames, links: l }, { seed: s, batching, naming: renamedNames, links: l }))
      )
    ), 300_000);
});

/** Shrunk from the relations. Each passes O1, O2 and O5: every tab agrees with the server, on a table that lost a player's action. */
describe("the relations catch tldraw losing a revert made offline", () => {
  const still: Playing["links"] = { ann: [0, 0], bo: [0, 0], cy: [0, 0] };
  const deleted = (image: string) => `shape ${imageShapeId(image)}`;

  it("SURPRISE: bo pastes an image, his connection blips, he deletes it while reconnecting, and the image comes back", async () => {
    const ops: PlayOp[] = [
      { kind: "advance", ms: 2 },
      { kind: "player", player: "bo", action: { kind: "paste image", image: "bo-img0", at: { x: 1289, y: -230 } } },
      { kind: "advance", ms: 47 },
      { kind: "player", player: "bo", action: { kind: "delete image", image: "bo-img0" } },
    ];
    const plain: Playing = { seed: 0, batching: "browser", naming: plainNames, links: still };
    const blip: Playing = { ...plain, fault: { at: 3, fault: { kind: "disconnect", player: "bo", closeLateBy: 0, awayMs: 0, newSession: false } } };
    const first = await play(ops, plain);
    const second = await play(ops, blip);
    expect(first.table.shapes[imageShapeId("bo-img0")]).toBeUndefined();
    expect(second.table.shapes[imageShapeId("bo-img0")]).toBeDefined();
    expect(differences(first, plain, second, blip)).toEqual([deleted("bo-img0")]);
    expect(second.pinned).toEqual([deleted("bo-img0")]);
  });

  it("SURPRISE: bo moves his card to ann's playmat, his connection blips, he moves it to the Stack, and it lands at the playmat's x and the Stack's y", async () => {
    const ops: PlayOp[] = [
      { kind: "player", player: "bo", action: { kind: "move card to zone", card: "s1c0", zone: "playmat of seat-0" } },
      { kind: "advance", ms: 50 },
      { kind: "player", player: "bo", action: { kind: "move card to zone", card: "s1c0", zone: "stack" } },
    ];
    const plain: Playing = { seed: 0, batching: "browser", naming: plainNames, links: still };
    const blip: Playing = { ...plain, fault: { at: 2, fault: { kind: "disconnect", player: "bo", closeLateBy: 0, awayMs: 0, newSession: false } } };
    const first = await play(ops, plain);
    const second = await play(ops, blip);
    const playmat = (await play(ops.slice(0, 1), plain)).table.cards.s1c0;
    expect(second.table.cards.s1c0.x).toBe(playmat.x);
    expect(second.table.cards.s1c0.y).toBe(first.table.cards.s1c0.y);
    expect(second.table.cards.s1c0.x).not.toBe(first.table.cards.s1c0.x);
    expect(differences(first, plain, second, blip)).toEqual(["card s1c0"]);
    expect(second.pinned).toEqual(["card s1c0"]);
  });

  it("SURPRISE: ann taps a card and untaps it, her connection blips before the server hears, and the card stays tapped", async () => {
    const ops: PlayOp[] = [
      { kind: "player", player: "ann", action: { kind: "tap", card: "s0c2" } },
      { kind: "advance", ms: 33 },
      { kind: "player", player: "ann", action: { kind: "tap", card: "s0c2" } },
    ];
    const plain: Playing = { seed: 0, batching: "browser", naming: plainNames, links: still };
    const blip: Playing = { ...plain, fault: { at: 3, fault: { kind: "disconnect", player: "ann", closeLateBy: 0, awayMs: 0, newSession: false } } };
    const first = await play(ops, plain);
    const second = await play(ops, blip);
    expect(differences(first, plain, second, blip)).toEqual(["card s0c2"]);
    expect(second.pinned).toEqual(["card s0c2"]);
  });

  it("SURPRISE: a duplicated client→server frame gets a second push_result; cy's client resets its connection, and an image she pastes and deletes comes back", async () => {
    const ops: PlayOp[] = [
      { kind: "player", player: "cy", action: { kind: "move cursor", at: { x: -166, y: 2 } } },
      { kind: "advance", ms: 0 },
      { kind: "player", player: "cy", action: { kind: "paste image", image: "cy-img1", at: { x: -957, y: -438 } } },
      { kind: "advance", ms: 495 },
      { kind: "player", player: "cy", action: { kind: "delete image", image: "cy-img1" } },
    ];
    const plain: Playing = { seed: 0, batching: "test", naming: plainNames, links: still };
    const doubled: Playing = { ...plain, fault: { at: 1, fault: { kind: "duplicate", player: "cy", direction: "client→server" } } };
    const first = await play(ops, plain);
    const second = await play(ops, doubled);
    expect(second.trace).toContain("Received push_result for a push request that is not at the front of the queue");
    expect(differences(first, plain, second, doubled)).toEqual([deleted("cy-img1")]);
    expect(second.pinned).toEqual([deleted("cy-img1")]);
  });
});
