# Plan: build the sync harness

The design is in `DESIGN.md`, next to this file. This file holds the steps. Delete each step's
section once it's done; git keeps the story.

Every step leaves tldraw's server as the only adapter. Building a replacement comes after this
plan.

```mermaid
flowchart TD
  D(["Design ✓"]) --> S1
  S1["1 · Extract the SyncTable port ✓"] --> S2
  S2["2 · Port contract tests (Tier 1) ✓"] --> S3
  S3["3 · One headless client over a fake socket ✓"] --> S4
  S4["4 · Determinism: tldraw vs itself ✓"] --> S5
  S5["5 · Fake network + wire ops + O1, O2 ✓"] --> S6
  S6["6 · Domain ops through a real Editor ✓"] --> S7
  S7["7 · Sync invariants + metamorphic (O4, O5)"] --> S8
  S8["8 · Evil servers + differential (O3)"] --> S9
  S9["9 · Protocol coverage + old schemas (O6)"] --> S10
  S10["10 · Real sockets + Playwright (Tiers 3, 4)"] --> S11
  S11["11 · Load harness"] --> R(["Ready to judge a replacement"])

  HERE{{"📍 you are here"}} -.-> S7
  S7 -.- JUMP[/"telling sign:<br/>catches the card-jump bug"/]

  classDef here fill:#ffd54f,stroke:#e65100,stroke-width:3px,color:#000
  classDef done fill:#c8e6c9,stroke:#2e7d32,color:#000
  classDef sign fill:#e1bee7,stroke:#6a1b9a,color:#000
  class HERE,S7 here
  class D,S1,S2,S3,S4,S5,S6 done
  class JUMP sign
```

## 7 · Sync invariants and metamorphic relations (O4, O5)

No time travel, no resurrection, no echo regression, sessions end clean. Metamorphic: reorder
disjoint ops, insert disconnect/reconnect, duplicate frames, rename ids.

- **Expect:** the telling sign: a shrunk trace for `cards-jump-to-entry-position`.
- **Learn:** the card-jump bug's cause, if we catch it. If we don't, what the generator can't
  reach yet: bias it toward reconnect mid-drag and server writes mid-drag.
- **Lead from step 2:** a reconnect under the same session id, with the old socket's close
  arriving late, cancels the live session. `server.ts` takes the session id from the client.
  Generate that case. Step 5 found its twin: a tab's older connection reaching the server after
  its newer one takes the session, and the live client waits forever for a connect reply. Both
  are reachable with `network.ts` options (`opensRace`, late close), off by default. Step 6 found
  a third face: a reloaded tab receives its dead predecessor's push_result. `opensRace` covers it
  too. Late closes are on by default.
- **Leads from step 6:** bias toward card removals and `PlayCard` landing during a split drag
  (`PickUp` / `DragAlong` / `LetGo` in `domainCommands.ts`). Bindings are out of mixed runs
  (`tableCommandsOver(slots)`) because of a known divergence; see `FINDINGS.md`.
- Clock values in frames: an Editor stamps presence `lastActivityTimestamp`, so compare clock
  readings relative to the run's start.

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
