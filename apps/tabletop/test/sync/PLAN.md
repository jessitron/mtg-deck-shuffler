# Plan: build the sync harness

The design is in `DESIGN.md`, next to this file. This file holds the steps. Delete each step's
section once it's done; git keeps the story.

Every step leaves tldraw's server as the only adapter. Building a replacement comes after this
plan.

```mermaid
flowchart TD
  D(["Design ✓"]) --> S1
  S1["1 · Extract the SyncTable port"] --> S2
  S2["2 · Port contract tests (Tier 1)"] --> S3
  S3["3 · One headless client over a fake socket"] --> S4
  S4["4 · Determinism: tldraw vs itself"] --> S5
  S5["5 · Fake network + wire ops + O1, O2"] --> S6
  S6["6 · Domain ops through a real Editor"] --> S7
  S7["7 · Sync invariants + metamorphic (O4, O5)"] --> S8
  S8["8 · Evil servers + differential (O3)"] --> S9
  S9["9 · Protocol coverage + old schemas (O6)"] --> S10
  S10["10 · Real sockets + Playwright (Tiers 3, 4)"] --> S11
  S11["11 · Load harness"] --> R(["Ready to judge a replacement"])

  HERE{{"📍 you are here"}} -.-> S1
  S7 -.- JUMP[/"telling sign:<br/>catches the card-jump bug"/]

  classDef here fill:#ffd54f,stroke:#e65100,stroke-width:3px,color:#000
  classDef done fill:#c8e6c9,stroke:#2e7d32,color:#000
  classDef sign fill:#e1bee7,stroke:#6a1b9a,color:#000
  class HERE,S1 here
  class D done
  class JUMP sign
```

## 1 · Extract the `SyncTable` port

`SyncTable` interface plus a `TLSocketRoom` adapter in `rooms.ts`. `server.ts`, `cardArrival`,
`cardRemoval`, `seatJoined`, `tableFurniture` call the port. Export the table schema.

- **Expect:** every existing test and `./verify.sh` stays green. No behavior change.
- **Learn:** whether the port is five operations, or whether something else reaches into
  `entry.room`.

## 2 · Port contract tests (Tier 1)

Tests against `SyncTable` alone: no clients, no network. `updateStore` then `getCurrentSnapshot`;
session counts; `onSessionRemoved`. Express server writes as data (put / patch / remove), so the
same tests can run against a server in another process later (`DESIGN.md`, last section).

- **Expect:** the tldraw adapter passes.
- **Learn:** the semantics we've been relying on without knowing it. Does `updateStore` apply
  before it resolves? What does a throwing transaction leave behind?

## 3 · One headless client over a fake socket

A `TLSyncClient` with no React and no DOM, connected to the adapter in-process through a fake
socket that hands frames across by hand. One scripted scenario: connect, put a shape, see it on
the server.

- **Expect:** convergence for that one scenario.
- **Learn:** whether `TLSyncClient` runs headless, and the smallest socket shape both sides
  accept. If it won't run headless, that changes steps 5–7.

## 4 · Determinism: tldraw vs itself

Fake clock (Vitest fake timers), seeded `Math.random`. Run the step 3 scenario twice on one seed
and compare every frame.

- **Expect:** two identical runs.
- **Learn:** whether anything in tldraw escapes our control. This is the first likely surprise.
  If something escapes, stop and bring it back to Jess. Also: whatever we had to control here
  (clock, randomness, idle) is the spec for the sim control face every replacement must ship
  (`DESIGN.md`, "What any replacement must bring").

## 5 · Fake network, wire ops, convergence and reference model

The simulator: a queue per link with delay, drop, reorder, duplicate, partition. `fc.commands`
over wire ops (`Put`, `Patch`, `Remove`, presence), server writes, faults, time. Oracles O1
(convergence) and O2 (reference model).

- **Expect:** tldraw passes nearly everything. Each failure is a tldraw bug or a harness bug,
  and the shrunk trace tells us which.
- **Learn:** how many seeds per second we get; how many we can afford per `npx vitest run`
  versus a nightly job.

## 6 · Domain ops through a real `Editor`

`PlayCard`, `DragCard`, `TapCard`, `Undo`, and the rest, run through a tldraw `Editor` under
jsdom so the pushes match a browser's. Mixed with wire ops in one run.

- **Expect:** traces that read like a game.
- **Learn:** whether jsdom carries the `Editor` well enough, and how much slower domain ops run
  than wire ops.

## 7 · Sync invariants and metamorphic relations (O4, O5)

No time travel, no resurrection, no echo regression, sessions end clean. Metamorphic: reorder
disjoint ops, insert disconnect/reconnect, duplicate frames, rename ids.

- **Expect:** the telling sign: a shrunk trace for `cards-jump-to-entry-position`.
- **Learn:** the card-jump bug's cause, if we catch it. If we don't, what the generator can't
  reach yet: bias it toward reconnect mid-drag and server writes mid-drag.

## 8 · Evil servers and differential testing (O3)

The gallery of broken adapters from `DESIGN.md`. Each is a candidate, so this is where O3
(compare to tldraw, strict) gets built.

- **Expect:** every evil server fails with a shrunk trace.
- **Learn:** which oracles are missing. An evil server that passes names the oracle to write.

## 9 · Protocol coverage and old schemas (O6)

Count which wire message types each run exercises. Add clients on an older schema version. The
oracle accepts a migration or a clean refusal (told to reload, table untouched); live migration
is out of scope.

- **Expect:** every message type appears in a normal nightly run.
- **Learn:** which paths tldraw has that we never reach. tldraw migrates old clients; a
  replacement may refuse them instead.

## 10 · Real sockets and Playwright (Tiers 3, 4)

A few scenarios over real `ws` through the `server.ts` upgrade path. Two browsers, one drag.

- **Expect:** the adapter wiring works end to end.
- **Learn:** whether existing `verify.sh` coverage already does this job.

## 11 · Load harness

Reuse the step 6 clients over real `ws`. Workload: drag bursts, arrival bursts at turn starts,
reconnect storms, hours-long runs. Spans to Honeycomb `local`.

- **Expect:** numbers for fan-out latency, ack latency, memory per table, CPU per frame.
- **Learn:** tldraw's ceiling on our hardware: the baseline a replacement has to beat.
