# Design: a test harness for replacing tldraw's sync server

The steps to build it: `PLAN.md`, next to this file. The harness lives here, in
`apps/tabletop/test/sync/`, until a second ship needs a `SyncTable`.

The goal: a harness thorough enough to judge any replacement for tldraw's sync server.

**A telling sign we're there:** it catches `cards-jump-to-entry-position` against tldraw's own
server, as a failing seed shrunk to the steps that cause it. That bug has beaten every other
approach (`notes/RESEARCH-cards-jump-to-entry-position.md`). Catching it doesn't make the harness
complete; it shows the harness reaches the places real bugs hide.

## What we'd be replacing

The server touches tldraw sync at five points, all now behind the `SyncTable` port in
`src/server/syncTable.ts`:

| Use                                               | Where                                                        |
| ------------------------------------------------- | ------------------------------------------------------------ |
| `new TLSocketRoom({ schema, onSessionRemoved })`  | `rooms.ts`                                                   |
| `room.handleSocketConnect({ sessionId, socket })` | `server.ts` ws upgrade                                       |
| `room.updateStore(fn)` — server-originated writes | `cardArrival`, `cardRemoval`, `seatJoined`, `tableFurniture` |
| `room.getCurrentSnapshot()` — server-side reads   | `hasInstance`, `stackCardCount`, `tableFurniture`            |
| `room.getNumActiveSessions()`                     | `server.ts` span attribute                                   |

Phase one keeps tldraw's client (`useSync` from `@tldraw/sync`) and its wire protocol, and
replaces only the server. Once the harness passes against the current protocol, the protocol
opens up. Persistence waits until later too: a restart still forgets every table.

The thing under test has two faces:

```mermaid
flowchart LR
  subgraph clients["Clients (unchanged)"]
    C1[TLSyncClient]
    C2[TLSyncClient]
  end
  subgraph server["Sync server (replaceable)"]
    W["Wire face<br/>tldraw sync protocol over ws"]
    D["Server face<br/>updateStore / snapshot / sessions"]
    R[(Room state)]
    W --> R
    D --> R
  end
  C1 <-->|frames| W
  C2 <-->|frames| W
  App["Tabletop server code<br/>(cardArrival, seatJoined...)"] --> D
```

**Idea 0: name the port first.** Write a `SyncTable` interface that holds exactly the five
uses above, and make `TLSocketRoom` its first adapter. `SyncTable`, not `SyncTable`: we're
heading toward modeling tables, and "room" is tldraw's word, so it stays inside the adapter.
Not `SharedTable` either; that's a domain term, and this port is generic. The harness targets the port. Then the
replacement is "a second adapter that passes the same harness." That's the DDD Tier III shape,
and it gives the harness one thing to aim at.

## Do we need a full distributed system to test this?

No. One server, N clients, one process. The distribution lives in the network between them,
and we can fake the network.

**Deterministic simulation testing** (the FoundationDB / TigerBeetle trick):

- Real `TLSyncClient`s, headless (no React, no DOM — `TLSyncClient` takes a store and a socket).
- The server under test, in-process.
- A **fake socket** in between that we control: every frame goes into a queue, and the
  simulator decides when (or whether) it's delivered.
- A **fake clock** (tldraw throttles flushes and prunes sessions on timers) and a **seeded RNG**.

One seed = one exact replay. A failing seed is a bug report.

```mermaid
flowchart TB
  Seed[(seed)] --> Sim
  subgraph Sim["Simulator — one process, one thread"]
    Clock[Fake clock]
    Net["Fake network<br/>queue per link:<br/>delay · drop · reorder · duplicate · partition"]
    subgraph Actors
      A1["Client A<br/>(TLSyncClient + store)"]
      A2["Client B"]
      A3["Client C (old schema)"]
      SP["Server writer<br/>(updateStore calls)"]
    end
    SUT["Server under test<br/>(SyncTable adapter)"]
    A1 & A2 & A3 <--> Net <--> SUT
    SP --> SUT
  end
  Sim --> Oracles{{Oracles}}
  Oracles --> Verdict[pass / failing seed + shrunk trace]
```

Real `ws` sockets come in only at the top tier (below), to prove the adapter wires up.

## Generating the scenarios

**Model-based property tests** with fast-check's `fc.commands`. Each command is a thing that
can happen at a table:

- Client ops, in two layers:
  - **Domain layer** — what players do: `PlayCard`, `DragCard(path)` (many pointer-move writes;
    tldraw writes on every move, not on drop), `TapCard`, `FlipCard`, `MoveToGraveyard`,
    `AdjustLife`, `AddCounter`, `Undo`, `Redo`, `PointerMove` (presence), `Select`.
  - **Wire layer** — everything a client can send: a push of any mix of `Put(record)`,
    `Patch(id, diff)`, `Remove(id)`, plus a presence update. Every domain op compiles down to
    this.
- Server ops: `ServerWrite(fn)` — an arbitrary `updateStore` transaction. The sync layer
  doesn't know about cards or seats; it sees a server-originated put or remove.
- Faults: `Disconnect(client)`, `Reconnect(client)`, `DelayLink(ms)`, `Partition(client)`,
  `Heal`, `DuplicateFrame`, `ClockJump`. (`ServerRestart` joins when persistence does.) Drop and
  reorder inside one connection break what ws promises; tldraw doesn't survive them, by design.
  The realistic faults are races between a client's connections, and late closes.
- Time: `Advance(ms)`, `Quiesce` (deliver everything, run all timers)

**Generate in both layers, mixed in one run.** Domain ops give realistic traffic, and their
shrunk traces read like a game ("Evelyn drags a card, disconnects, undoes"). They miss what our
app never sends today but the server must still handle:

- record types and shapes we don't use (bindings, arrows, text, pages)
- odd shapes of pushes: put twice in one push, patch then remove in one push, remove a record
  that doesn't exist, patch a record another client just removed
- big pushes (hundreds of records) and big records
- a client on an older schema version

Wire ops cover those. One risk: a domain op can write records the tldraw client produces on its
own — `Undo` rewrites old values, and selection rides on presence. Run the domain ops through a
tldraw `Editor` under jsdom, the way tldraw's own tests run it, rather than hand-building records, so the pushes are the ones a real
browser sends.

`Undo` is also a good test of the time-travel invariant: it sets old values on purpose, and the
invariant has to tell that apart from a server reverting them.

fast-check shrinks a failing 400-step run down to the 6 steps that matter. That shrunk trace
is the gift.

**Bias the generator toward the hard places**: concurrent edits to the _same_ shape, a server
write landing mid-drag, reconnect while a push is unacknowledged, a client offline long enough
to get pruned.

## Oracles — how we know it's wrong

This is where to get clever. Several independent oracles, because each catches a different
class of bug.

```mermaid
flowchart LR
  Run[Simulated run] --> O1[Convergence]
  Run --> O2[Reference model]
  Run --> O3[Differential vs tldraw]
  Run --> O4[Metamorphic]
  Run --> O5[Domain invariants]
  Run --> O6[Protocol conformance]
```

### O1. Convergence

After `Quiesce`, every connected client's store equals the server snapshot. Cheap, catches
most protocol bugs. It's the baseline every candidate must pass.

### O2. Reference model

A dumb, obviously-correct model: a `Map<id, record>`. After each push reaches the server, the
server's records must equal the model with the push applied, or the model unchanged; nothing else.
Every push_result is checked against what the server did: a commit wrote the diff as sent, a
rebase wrote what its rebase diff says, a discard changed nothing (**no lost acknowledged
writes**). The model reads the server after each push rather than trusting push_results, because
tldraw can commit a push and lose its result when the session is cancelled.

### O3. Differential testing against tldraw — tldraw is the oracle

Run the same seed against `TLSocketRoom` and against the candidate, and compare what each
_client observed_, not internals. tldraw's own server becomes the spec we didn't have to
write.

The spec, to start: **converge to what tldraw would have done.** Compare final converged
states, strict. tldraw makes choices (rebase order, which push gets discarded) that a candidate
could make differently and still be correct; when that happens, the difference is information,
not a failure. Each one is a question: "is tldraw's behavior here the one we want?" Log them.

**Run tldraw against itself.** Same seed, two runs of `TLSocketRoom`. They should match. When
they don't, either the simulator leaks nondeterminism (a real timer, `Math.random`, an unseeded
id) or tldraw does. Either is worth knowing, and the second one tells us where strict comparison
can't hold. This check comes first, before any candidate exists.

### O4. Metamorphic relations

Change the input in a way that shouldn't change the output:

- Same ops, different delivery interleaving → same final state (for ops on disjoint shapes).
- Insert `Disconnect` + `Reconnect` anywhere → same final state as never disconnecting.
- Duplicate any frame → same final state (idempotence).
- Rename every shape id by a bijection → same final state, renamed.

These need no knowledge of the correct answer. They're the strongest oracles for a new design.

### O5. Sync invariants

Truths about the sync layer, checked after every step, not only at quiesce. No cards, no
seats — those belong to the Tabletop code above the port (one card per `instanceId` is
`cardArrival`'s promise, not the sync layer's).

- **No time travel.** A record never takes on a value it had before, unless some write set that
  value again. `cards-jump-to-entry-position` is this invariant breaking: positions revert to the
  arrival write with no new arrival. If the harness reproduces that bug against `TLSocketRoom` —
  `didReconnect` is the open suspect. Catching it is the telling sign at the top.
- **No resurrection.** A removed record stays removed unless someone puts it again.
- **No echo regression.** A client's own write, once it sees it, never flickers back to an older
  value.
- **Sessions end clean.** Presence for a removed session is gone after prune; `onSessionRemoved`
  fires once per session, with the right `numSessionsRemaining`.

### O6. Protocol conformance

Phase one keeps tldraw's wire protocol, so the candidate must speak it. Enumerate the
message types (connect / connect-reply, push / push_result: commit · discard · rebase_and_commit,
patch, ping / pong, incompatibility rejects for schema too old / too new, presence) and assert:

- every type gets exercised (coverage counter in the harness report);
- an old-schema client gets migrated, or gets a clean refusal: it's told to reload, and the
  table isn't touched. Either passes. Live schema migration comes later.

## Prove the harness can fail: evil servers

A harness that never fails proves nothing. Keep a gallery of deliberately broken adapters, and
require each one to fail with a shrunk trace:

| Evil server                                     | Should be caught by    |
| ----------------------------------------------- | ---------------------- |
| Drops every 50th push silently                  | O1, O2                 |
| Last-writer-wins by _client_ timestamp          | O3, O4                 |
| Never rebases, commits stale pushes             | O1, O5 echo regression |
| Broadcasts a patch back to its own sender       | O5 echo regression     |
| Applies server writes without notifying clients | O1                     |
| Keeps presence after a session is pruned        | O5 sessions end clean  |
| Resends a stale snapshot on reconnect           | O5 time travel         |

This is mutation testing aimed at the harness. If an evil server passes, write the missing oracle.

## Tiers

```mermaid
flowchart BT
  T1["Tier 1 — Port contract<br/>SyncTable, no network, no clients<br/>updateStore / snapshot semantics"]
  T2["Tier 2 — Deterministic simulation<br/>fake net + fake clock + headless clients<br/>O1–O6, thousands of seeds per run"]
  T3["Tier 3 — Real sockets<br/>the ws upgrade path, a few scenarios"]
  T4["Tier 4 — Playwright<br/>two browsers, drag a card, both see it"]
  T1 --> T2 --> T3 --> T4
```

Tier 2 is the heart. It runs in Vitest; a nightly job can spin through many more seeds.

## Golden traces from real play

Record the frames of real sessions (Jess and Evelyn at a table) at the wire face, with
timing. Replay them through Tier 2 against the candidate. Real op mixes catch what the generator's
imagination misses. Bonus: the same recordings feed the load harness.

## The load harness, briefly

Reuse the Tier 2 client driver, swap the fake socket for real `ws`, and swap the generator for a
workload model:

- A table = 2–4 seats. Most traffic is drag bursts: ~60 writes/s per dragging client for
  1–2 s. Presence moves constantly.
- Server writes in bursts at turn starts (that's when cards arrive).
- **Reconnect storm**: every client of every table reconnects within seconds of a deploy.
- **Long tail**: rooms never leave the registry today (`rooms.ts`), so run for hours and
  watch memory per room.

Measure: fan-out latency (writer's push → last peer's patch), p99 ack latency, memory per room,
CPU per frame. Emit OTel spans so it lands in Honeycomb `local` and we can read it with the
tools we read prod with.

## What changes in production code

The port, and that's nearly all:

- `SyncTable` interface + the `TLSocketRoom` adapter, in `src/server/syncTable.ts`. The schema
  is in `src/server/tableSchema.ts`, so the harness builds clients that match.
- Server writes are read-then-write: `cardRemoval` and `tableFurniture` read inside the
  transaction. When writes become data, those reads move outside or become preconditions.

Everything else is test scaffolding: fake socket and network, simulator, clock, generators,
oracles, evil servers, headless clients.

Determinism needed no seam in production code. tldraw draws ids from `crypto` through nanoid, not
`Math.random`; its own `mockUniqueId` pins them. Vitest fake timers cover the timers and `Date`.
`test/sync/simulation.ts` owns all of it: one seed, one exact replay.

## If the replacement is in another language

The clients stay tldraw in the browser, so the harness stays TypeScript, and the oracles don't
change: they watch what clients see. What changes is everything that assumed the server lives in
our process.

```mermaid
flowchart LR
  subgraph node["Node — the harness"]
    Sim[Simulator + clients + oracles]
    Proxy["Fake network<br/>now a ws proxy"]
    Sim <--> Proxy
  end
  subgraph other["Other process — candidate"]
    Wire[Wire face]
    Ctl["Sim control face<br/>(test builds only)"]
    Srv[(Tables)]
    Wire --> Srv
    Ctl --> Srv
  end
  Proxy <-->|ws frames| Wire
  Sim -->|advance clock · seed · quiesce?<br/>server write · snapshot| Ctl
```

- **The port becomes a protocol.** `SyncTable` is a TypeScript interface; across a process
  boundary, `updateStore` and `getCurrentSnapshot` become messages. Write server writes as data
  (put / patch / remove), not as `fn` callbacks, and they cross the boundary unchanged.
- **Determinism is a requirement for the new server.** We can't fake another process's clock
  or random numbers from Node, so a candidate ships a sim control face: take a seed, advance a clock we
  drive, answer "are you idle?" so `Quiesce` knows when to stop. That's how FoundationDB and
  TigerBeetle work: the system is built to be simulated. Without it, runs stop being exact
  replays, and shrinking gets flaky.
- **The fake network becomes a proxy.** Same queues and faults, sitting between real sockets.
- **Seeds per second drop** by orders of magnitude. The nightly job carries more of the load.
- **The schema lives in TypeScript.** tldraw's server validates every record and runs down
  migrations for clients on older schemas (`TLSyncRoom`, `getMigrationsSince`). Our shape props
  and migrations (`mtgCardShape` and friends) are TS code. A server in another language ports
  them, or refuses every client that isn't on the current schema. Both are fine. Live schema
  migration comes later.
- **Evil servers stay TypeScript.** They test the harness, not the language.

### What any replacement must bring

- The tldraw wire protocol (phase one).
- A sim control face: seeded ids, a clock the harness drives that only moves forward, and an
  answer to "are you idle?" (Batching mode is a control too, but it lives in the clients.)
- Record validation against the current schema, ported from our TS shape definitions.
- For an old-schema client: migrate it, or refuse it cleanly.

Open for each replacement to decide: detect gaps in `serverClock` and resync, or trust ws not to
drop or reorder frames, the way tldraw does (`FINDINGS.md`, "tldraw trusts ws completely").

What this asks of the plan now: keep server writes and wire ops as plain data from step 2 on,
and keep the simulator talking to the server through one narrow seam, so it can grow a socket
later.
