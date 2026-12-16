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
- **Generators speak player actions** in the model's words. tldraw's wire ops (put, patch,
  remove) become one adapter's detail.

## The sync objectives

The spec, for tldraw and for whatever replaces it. Each step below checks some of them.

1. **One table.** Once the network is quiet, every connected player sees the same table.
2. **Nothing acknowledged is lost.** An action the server accepted stays in effect until another
   action changes it.
3. **No time travel.** Nothing goes back to an old state unless an action puts it there. A
   removed card stays gone unless it comes back.
4. **Your own action holds.** Once you see your action, it never flickers back.
5. **Disconnection is never silent.** A player whose actions aren't reaching the table finds out.
   A stale or late-closing connection can't take a live player's session.
6. **Server writes don't trample each other.** Writes to one table apply one after another.
7. **Sessions end clean.** A gone player's presence goes. A table's resources go when its last
   tab does.
8. **An out-of-date client is refused cleanly.** It's told to reload, and the table isn't touched.
9. **Every domain action reaches the Spine once,** naming its player. Moving a card between zones,
   a tap, a card turned over: each is one event, never zero, never two.
10. **Private stays private.** A peek at a face-down card shows only to the player peeking.

tldraw fails some of these on purpose or by design (`FINDINGS.md`). It can't meet 9 at all:
it has no actions, only record changes. Those checks start out as known failures, and the
replacement has to pass them.

```mermaid
flowchart TD
  S1["1–7 · Port, clients, fake network,<br/>Editor ops, O1 O2 O5 ✓"] --> A
  A["A · Objectives in DESIGN.md"] --> B
  B["B · Oracles read a domain view"] --> C
  C["C · Actions in the model's words"] --> D
  D["D · Metamorphic relations (O4)"] --> E
  E["E · A fake Spine (objective 9)"] --> F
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
notes. Move O1, O2, and O5 onto it. Freeform shapes (arrows, scribbles, sticky notes) project as
opaque shapes with a position, since the table keeps them.

- **Expect:** the existing seeds and pinned findings give the same verdicts.
- **Learn:** which tldraw records have no place in the domain view. Each one is either a gap in
  the model or something the new canvas doesn't need.

## C · Actions in the model's words

The generator's domain layer already drives a real tldraw `Editor` (step 6). Rename and reshape
its ops to the model's verbs: play a card, move it within a zone, move it between zones, tap,
turn over, peek, return to the library, discard. Each tldraw-specific op (drag paths, presence,
undo) goes into the tldraw adapter or out. The wire layer (arbitrary puts and patches) stays,
inside the tldraw adapter, because it's how we find tldraw's edges.

Generators nothing runs yet join the main property test here: `commanderMoves`, `cardsComeAndGo`
(the server returning a card, other players nudging it) in `domainCommands.ts`, and
`EveryoneDrops` / `EveryoneComesBack` in `tableCommands.ts`. They were the card-jump hunt's.

- **Expect:** shrunk traces read like a game in the model's words.
- **Learn:** which actions the model doesn't name yet (undo, counters, notes, life). Those are
  questions for the domain model, not for the harness.

## D · Metamorphic relations (O4)

Change the input in a way that shouldn't change the outcome: different latencies and seeds, an
inserted disconnect, a duplicated frame, ids renamed by a bijection. Compare domain views. A
draft is in git: `test/sync/metamorphic.ts` at commit f979ed26, never run.

- **Expect:** tldraw passes, apart from known findings.
- **Learn:** whether O4 catches anything O1, O2 and O5 miss.

## E · A fake Spine (objective 9)

Put a fake Spine in the simulator: it records the events the table sends. The oracle: each
domain action a player's tab acknowledged shows up once, naming that player, in an order that
agrees with the table. Against tldraw, only `card.returned` crosses today, so most of this
starts as known failures.

- **Expect:** `card.returned` passes, or the harness finds a way to send it twice.
- **Learn:** the event shape the new canvas has to produce, checked before it's built.

## F · Evil servers

The gallery of broken adapters from `DESIGN.md`, plus one per new objective (a server that drops
the Spine event on reconnect, one that broadcasts a peek). Each must fail with a shrunk trace.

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
