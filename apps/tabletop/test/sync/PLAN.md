# Plan: a sync harness to judge tldraw's replacement

The design is in `DESIGN.md`, next to this file. This file holds the steps. Delete each step's
section once it's done; git keeps the story.

We're replacing all of tldraw: editor, shapes, and sync. The new canvas speaks in the domain's
actions (`../../domain/`), and each one reaches the Spine as an event. The harness judges the new
sync by what sync is for, not by tldraw's protocol.

We build against tldraw, because it's the only implementation we have. The tests convert to the
new protocol cheaply if they talk about objectives, not about tldraw. So:

- **Oracles read the table, not records.** Each client's view is projected to a domain
  `TableState`: which cards are where, tapped or not, which face up, with what counters and notes.
  tldraw's records stay inside its adapter.
- **Generators speak actions,** tldraw's for now (create, move, delete, cursor); domain verbs
  join one at a time. tldraw's wire ops (put, patch, remove) are one adapter's detail.

## The sync objectives

The sync objectives are the spec, in `DESIGN.md`. Each step below checks some of them.

```mermaid
flowchart TD
  S1["1–7 · Port, clients, fake network,<br/>Editor ops, O1 O2 O5 ✓"] --> A
  A["A · Objectives in DESIGN.md"] --> B
  B["B · Oracles read a domain view"] --> C
  C["C · Actions, not records"] --> D
  D["D · Metamorphic relations (O4)"] --> E
  E["E · A fake Spine (objective 6)"] --> F
  F["F · Evil servers"] --> G
  G["G · Real sockets + Playwright"] --> H
  H["H · Load baseline"] --> R(["Ready to judge a replacement"])

  HERE{{"📍 you are here"}} -.-> A

  classDef here fill:#ffd54f,stroke:#e65100,stroke-width:3px,color:#000
  classDef done fill:#c8e6c9,stroke:#2e7d32,color:#000
  class HERE,A here
  class S1 done
```

## A · The objectives go into DESIGN.md

Rewrite `DESIGN.md` around the ten objectives above. Map each oracle (O1–O6) to the objectives
it checks, and name the objectives no oracle checks yet. Drop what assumed we keep tldraw's client:
"phase one", protocol conformance against tldraw's message types (O6), and the
other-language section's "the clients stay tldraw".

- **Expect:** most of 5–10 have no oracle yet. 8 (refusing an out-of-date client) gets a check
  of its own; it's small.
- **Learn:** whether the objectives are the right ten. This is the step to argue about.

## B · Oracles read a domain view

Project each client's store and the server's snapshot to a `TableState` (`src/shared/tableState.ts`
holds a start: which cards are present). Grow it to position, zone, tapped, face, counters,
notes. Move O1 and O2 onto it. O5 shrinks to presence: time travel, resurrection, and echo
regression go, since the objectives ask only that clients agree. Freeform shapes (arrows,
scribbles, sticky notes) project as opaque shapes with a position, since the table keeps them.

- **Expect:** the existing seeds give the same verdicts. Pinned findings stay pinned; a pin that
  reads O5's history checks asserts what the tab shows instead.
- **Learn:** which tldraw records have no place in the domain view. Each one is either a gap in
  the model or something the new canvas doesn't need.

## C · Actions, not records

The generator's domain layer already drives a real tldraw `Editor` (step 6). Put its ops behind
the adapter's player face as actions: create a shape, move it, delete it, move the cursor; and
the server face's: a card arrives, a card returns. That's enough to judge sync. Domain verbs
(tap, turn over, move between zones) join one at a time, later, as the model names them. The wire
layer (arbitrary puts and patches) stays inside the tldraw adapter, because it's how we find
tldraw's edges.

Generators nothing runs yet join the main property test here: `commanderMoves`, `cardsComeAndGo`
(the server returning a card, other players nudging it) in `domainCommands.ts`, and
`EveryoneDrops` / `EveryoneComesBack` in `tableCommands.ts`. They were the card-jump hunt's.

- **Expect:** shrunk traces read like a game.
- **Learn:** which tldraw ops don't fit the two faces.

## D · Metamorphic relations (O4)

Change the input in a way that shouldn't change the outcome: different latencies and seeds, an
inserted disconnect, a duplicated frame, ids renamed by a bijection. Compare domain views. A
draft is in git: `test/sync/metamorphic.ts` at commit f979ed26, never run.

- **Expect:** tldraw passes, apart from known findings.
- **Learn:** whether O4 catches anything O1, O2 and O5 miss.

## E · A fake Spine (objective 6)

Put a fake Spine in the simulator: it records the events the table sends. The oracle: every
accepted action shows up at least once, naming its player. The Spine drops duplicates. Against tldraw, only `card.returned` crosses today, so most of this
starts as known failures.

- **Expect:** `card.returned` passes, or the harness finds a way to lose it.
- **Learn:** the event shape the new canvas has to produce, checked before it's built.

## F · Evil servers

The gallery of broken adapters from `DESIGN.md`, plus one per new objective (a server that drops
the Spine event on reconnect, one that sends a joining client an empty table). Each must fail with a shrunk trace.

- **Expect:** every evil server fails.
- **Learn:** which oracles are missing. An evil server that passes names the oracle to write.

## G · Real sockets and Playwright

A few scenarios over real `ws` through the `server.ts` upgrade path. Two browsers, one drag.

- **Expect:** the adapter wiring works end to end.
- **Learn:** whether existing `verify.sh` coverage already does this job.

## H · Load baseline

Reuse the simulated clients over real `ws`. Workload: drag bursts, arrival bursts at turn starts,
reconnect storms, hours-long runs. Spans to Honeycomb `local`.

- **Expect:** numbers for fan-out latency, ack latency, memory per table, CPU per action.
- **Learn:** tldraw's ceiling on our hardware: the baseline the replacement has to beat.
