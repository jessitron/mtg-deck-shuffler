# Design: a test harness for replacing tldraw

The steps to build it: `PLAN.md`, next to this file. The harness lives here, in
`apps/tabletop/test/sync/`, until a second ship needs it.

We're replacing all of tldraw: editor, shapes, and sync. The new canvas speaks in the domain's
actions (`../../domain/`), and each one reaches the Spine as an event. The harness judges that
canvas's sync by what sync is for, not by tldraw's protocol. We build the harness against tldraw,
because it's the only implementation we have, and it carries over if its checks talk about the
objectives below and never about tldraw's records or frames.

> **Q for Jess:** the harness started as "judge a replacement sync server." Now it judges a whole
> replacement canvas, but only its sync. Does "sync harness" still name it, or is it the
> table's harness?

@AI: feels like sync is the hard part here that needs a lot of testing.

## The sync objectives

The spec, for tldraw and for whatever replaces it.

@AI where did you come up with these? I feel like they're pretty arbitrary. Where is stuff about new clients connecting and seeing the current state? Seeing each others' cursors (but the spine doesn't see that)?

1. **One table.** Once the network is quiet, every connected player sees the same table.

@AI: this one is carrying a lot.

2. **Nothing acknowledged is lost.** An action the server accepted stays in effect until another
   action changes it.

@AI: "stays in effect" is a weird way to say it. it is known by each client and the Spine

3. **No time travel.** Nothing goes back to an old state unless an action puts it there. A
   removed card stays gone unless it comes back.
4. **Your own action holds.** Once you see your action, it never flickers back.

@AI: that seems like a duplicate? 3 and 4 ... this is a lot of heft for one bug

5. **Disconnection is never silent.** A player whose actions aren't reaching the table finds out.
   A stale or late-closing connection can't take a live player's session.
6. **Server writes don't trample each other.** Writes to one table apply one after another.
7. **Sessions end clean.** A gone player's presence goes. A table's resources go when its last
   tab does.
8. **An out-of-date client is refused cleanly.** It's told to reload, and the table isn't touched.
9. **Every domain action reaches the Spine once,** naming its player. Moving a card between zones,
   a tap, a card turned over: each is one event, never zero, never two.

@AI: I'm not asking for exactly-once delivery here. The spine can dedup. the sync server can at-least-once.

10. **Private stays private.** A peek at a face-down card shows only to the player peeking.

@AI: that is not a problem for the sync harness. I don't care if the client browser finds out about it. It's up to the UI to not show it. We don't need to complicate sync with it.

> **Q for Jess:** are these the right ten? Candidates I left out, each one sentence:
>
> - **Your action shows at once.** A player sees their own action before the server answers.
>   That's latency compensation; tldraw does it, and a server-authoritative canvas might not.
>   It's a feel requirement more than a sync one, and the load baseline (step H) would measure
>   it.

@AI: again, a UI question, not the sync.

> - **Order is the table's order.** Two players act on one card; everyone sees the same winner.
>   Objective 1 covers the end state, not which one won. Does it matter who wins, as long as
>   everyone agrees?

@AI: seems covered by "one table"

> - **A reload shows the table.** A reloaded tab never shows an empty table as if it were the
>   real one (`FINDINGS.md`, face 4). Objective 5 half-covers it.
>
> And two I'd question:
>
> - **6** is about our server code, not the protocol. In a canvas where server writes are
>   domain actions like any other, it folds into 2. Keep it separate?
> - **7**'s second half (a table's resources go) is a memory leak check, closer to the load
>   baseline than to sync. Move it to step H?

tldraw fails some of these by design (`FINDINGS.md`). It can't meet 9 at all: it has no actions,
only record changes. Those checks start as known failures, and the replacement has to pass them.

## Which oracle checks which objective

| Objective                         | Checked by                                       | Against tldraw today                                          |
| --------------------------------- | ------------------------------------------------ | ------------------------------------------------------------- |
| 1 · One table                     | O1 convergence                                   | Passes, apart from pinned findings                            |
| 2 · Nothing acknowledged is lost  | O2 reference model                               | Fails on a reloaded tab's stolen push_result (pinned)         |
| 3 · No time travel                | O5 time travel, resurrection; O4                 | Fails by three paths to cards jumping back (pinned)           |
| 4 · Your own action holds         | O5 echo regression                               | Fails after a connect reply drops a waiting write (pinned)    |
| 5 · Disconnection is never silent | O5, in part: a loss is excused if the tab showed offline | Fails: stale connections take sessions (pinned)       |
| 6 · Server writes in order        | nothing yet                                      | —                                                             |
| 7 · Sessions end clean            | O5 presence, `onSessionRemoved` counts           | Presence passes; table resources unchecked                    |
| 8 · Out-of-date client refused    | nothing yet                                      | —                                                             |
| 9 · Each action reaches the Spine once | nothing yet (step E: a fake Spine)          | Can't: only `card.returned` crosses                           |
| 10 · Private stays private        | nothing yet                                      | —                                                             |

Unchecked: 6, 8, 9, 10, and the half of 5 that says the player finds out. O5 today excuses a loss
when the tab looked offline; it doesn't fail a tab that loses writes while looking online. That's
the check `session-id-trust` needs.

- **8** gets a check of its own. It's small: a client on an older schema connects; it gets a
  reload message and the table's state is unchanged.
- **10** needs a peek in the generator (step C) and an oracle that reads each client's view for
  the peeked card's face. tldraw has no private state at all, so this starts as a known failure
  the first time a peek exists.
- **6** is checkable against tldraw today: two server writes racing on one table, the second
  reading what the first wrote.

> **Q for Jess:** is a check that starts as a known failure worth writing against tldraw, or does
> it wait for the replacement? I'd write 9 and 10 now: they fix the shape the new canvas has to
> produce before it's built.

@AI: don't care

## The thing under test

Today the server touches tldraw sync at five points, all behind the `SyncTable` port in
`src/server/syncTable.ts`:

| Use                                               | Where                                                        |
| ------------------------------------------------- | ------------------------------------------------------------ |
| `new TLSocketRoom({ schema, onSessionRemoved })`  | `rooms.ts`                                                   |
| `room.handleSocketConnect({ sessionId, socket })` | `server.ts` ws upgrade                                       |
| `room.updateStore(fn)` — server-originated writes | `cardArrival`, `cardRemoval`, `seatJoined`, `tableFurniture` |
| `room.getCurrentSnapshot()` — server-side reads   | `hasInstance`, `stackCardCount`, `tableFurniture`            |
| `room.getNumActiveSessions()`                     | `server.ts` span attribute                                   |

`SyncTable` has tldraw's shape: a store, records, snapshots. The replacement's port speaks
actions: a card arrives, a card returns to its library, a seat is taken. The harness drives a
table through an adapter that offers both faces:

- **Player face:** a client performs a domain action and reports the table it sees.
- **Server face:** the Tabletop server performs a domain action (a card arrives from the
  Shuffler, a card returns) and reads the table.

tldraw's adapter compiles actions down to Editor calls and `updateStore` transactions. The
replacement's adapter passes them through. Each adapter projects what it holds to a domain
`TableState` (step B), and the oracles read only that.

```mermaid
flowchart LR
  subgraph harness["Harness"]
    G[Generators<br/>domain actions + faults]
    O{{Oracles<br/>read TableState}}
  end
  subgraph tl["tldraw adapter"]
    E["Editor under jsdom<br/>+ TLSyncClient"]
    R[TLSocketRoom]
    E <-->|tldraw frames| R
  end
  subgraph nc["New canvas adapter"]
    C[Canvas client]
    S[Table server]
    C <-->|action frames| S
  end
  G --> tl
  G --> nc
  tl --> O
  nc --> O
```

Persistence waits until later: a restart still forgets every table.

## Do we need a full distributed system to test this?

No. One server, N clients, one process. The distribution lives in the network between them,
and we can fake the network.

**Deterministic simulation testing** (the FoundationDB / TigerBeetle trick):

@AI: yeaaaaah, this sounds great

- Real clients, headless. For tldraw, a real `Editor` under jsdom with a `TLSyncClient`.
- The server under test, in-process.
- A **fake socket** in between that we control: every frame goes into a queue, and the
  simulator decides when (or whether) it's delivered.
- A **fake clock** and a **seeded RNG**.

One seed = one exact replay. A failing seed is a bug report.

```mermaid
flowchart TB
  Seed[(seed)] --> Sim
  subgraph Sim["Simulator — one process, one thread"]
    Clock[Fake clock]
    Net["Fake network<br/>queue per link:<br/>delay · drop · reorder · duplicate · partition"]
    subgraph Actors
      A1["Client A"]
      A2["Client B"]
      A3["Client C (out of date)"]
      SP["Server face<br/>(card arrives, card returns)"]
    end
    SUT["Table server under test"]
    Spine["Fake Spine<br/>(records events)"]
    A1 & A2 & A3 <--> Net <--> SUT
    SP --> SUT
    SUT --> Spine
  end
  Sim --> Oracles{{Oracles}}
  Oracles --> Verdict[pass / failing seed + shrunk trace]
```

Real `ws` sockets come in only at the top tier (below), to prove the adapter wires up.

Determinism needed no seam in production code. tldraw draws ids from `crypto` through nanoid, not
`Math.random`; its own `mockUniqueId` pins them. Vitest fake timers cover the timers and `Date`.
`simulation.ts` owns all of it: one seed, one exact replay.

## Generating the scenarios

**Model-based property tests** with fast-check's `fc.commands`. Each command is a thing that
can happen at a table:

- **Player actions, in the model's words:** play a card, move it within a zone, move it between
  zones, tap, turn over, peek, return it to the library, discard. Drags write on every pointer
  move in tldraw; whether the new canvas does is its adapter's business.
- **Server actions:** a card arrives, a card returns, a seat is taken.
- **Faults:** `Disconnect`, `Reconnect`, `Reload`, `DelayLink`, `Partition`, `Heal`,
  `DuplicateFrame`, `ClockJump`. (`ServerRestart` joins when persistence does.) Drop and reorder
  inside one connection break what ws promises; tldraw doesn't survive them, by design. The
  realistic faults are races between a client's connections, and late closes.
- **Time:** `Advance(ms)`, `Quiesce` (deliver everything, run all timers).

Shrunk traces read like a game: "ann drags a card, disconnects, reloads."

**tldraw's adapter keeps a wire layer:** arbitrary pushes of puts, patches, and removes, odd
shapes of pushes, record types we don't use. That's how the harness found tldraw's edges, and it
stays inside that adapter. It doesn't carry over; the new canvas has no records to put.

> **Q for Jess:** the model doesn't name undo, counters, notes, or life yet. The generator needs
> them, or the harness can't judge them. Do they wait for the domain model, or does the harness
> name them provisionally and let the model catch up?

@AI: Wait. As long as our tests cover tldraw's domain of moves, deletes, mouse moves, creates etc, then our tests are good enough right now. Domain concepts get added later one at a time.

fast-check shrinks a failing 400-step run down to the 6 steps that matter. That shrunk trace
is the gift.

**Bias the generator toward the hard places:** two players acting on the same card, a server
action landing mid-drag, reconnect while an action is unacknowledged, a tab offline long enough
to get pruned, a reload while the link jitters.

## Oracles — how we know it's wrong

Several independent oracles, because each catches a different class of bug. Every one reads
domain `TableState`s, never records.

### O1. Convergence (objective 1)

After `Quiesce`, every connected client's table equals the server's. Cheap; catches most
protocol bugs.

### O2. Reference model (objective 2)

A dumb, obviously correct model of the table. After each action reaches the server, the
server's table equals the model with that action applied, or unchanged if the server refused it;
nothing else. An acknowledged action must be in effect. The model reads the server after each
action rather than trusting acknowledgments, because tldraw can apply a push and lose its result
when the session is cancelled.

@AI: this could be disputed if two players moved the same object to different places at the same time. One of them wins. Either is valid. The correction must be issued.

### O3. Differential testing (objectives 1–4)

Run the same seed against tldraw and against the candidate, and compare what each client
observed as `TableState`s. Where they differ, the difference is a question, not a failure: "is
tldraw's behavior here the one we want?" Log them.

**Run each against itself first.** Same seed, two runs. They should match. When they don't,
either the simulator leaks nondeterminism or the implementation does. That's done for tldraw
(`determinism.test.ts`, `editorDeterminism.test.ts`).

> **Q for Jess:** with a new protocol, the two runs can't share a fault schedule frame for frame:
> "drop the 7th frame" means different things. Differential testing then compares only final
> tables from the same actions and coarse faults. Worth keeping, or drop O3?

@AI: All I care about is the client-visible results and invariants. Not what tldraw does.

### O4. Metamorphic relations (objectives 1 and 3)

Change the input in a way that shouldn't change the outcome:

- Same actions, different delivery interleaving → same final table (for actions on different
  cards).
- Insert `Disconnect` + `Reconnect` anywhere → same final table as never disconnecting.
- Duplicate any frame → same final table.
- Rename every card id by a bijection → same final table, renamed.

These need no knowledge of the correct answer. They're the strongest oracles for a new design.

### O5. Sync invariants (objectives 3, 4, 5, 7)

Checked after every step, not only at quiesce.

- **No time travel.** A card never takes a position, zone, or face it had before, unless an
  action set it again.
- **No resurrection.** A removed card stays removed unless it comes back.
- **No echo regression.** A player's own action, once they see it, never flickers back.

@AI: we are seriously obsessed with the bug we've seen before. These seem excessive. Check that the two clients have the same info.

- **No silent loss.** A tab that loses an action must have shown it was offline.

@AI: what? the tab gets the action when it comes back

- **Sessions end clean.** A gone player's presence is gone after prune; each session's removal
  is reported once.

### O7. The Spine hears each action once (objective 9)

A fake Spine records the events the table sends. Each domain action a player's tab saw
acknowledged shows up once, naming that player, in an order that agrees with the table.

### O8. Private stays private (objective 10)

After a peek, no client but the peeker's ever holds the peeked card's face.

> **Q for Jess:** O6 (tldraw protocol conformance) is gone, so the numbers skip. Renumber, or
> name oracles by objective and drop the numbers?

## Prove the harness can fail: evil servers

A harness that never fails proves nothing. Keep a gallery of deliberately broken adapters, and
require each one to fail with a shrunk trace:

| Evil server                                       | Should be caught by          |
| ------------------------------------------------- | ---------------------------- |
| Drops every 50th action silently                  | O1, O2                       |
| Last-writer-wins by _client_ timestamp            | O3, O4                       |
| Applies stale actions without rebasing            | O1, O5 echo regression       |
| Sends an action back to its own sender as news    | O5 echo regression           |
| Applies server actions without telling clients    | O1                           |
| Keeps presence after a session is pruned          | O5 sessions end clean        |
| Resends a stale table on reconnect                | O5 time travel               |
| Hands a session to its oldest connection          | O5 no silent loss            |
| Drops the Spine event on reconnect                | O7                           |
| Sends the Spine event twice on retry              | O7                           |
| Broadcasts a peek                                 | O8                           |
| Accepts an out-of-date client                     | the objective 8 check        |

This is mutation testing aimed at the harness. If an evil server passes, write the missing oracle.

## Tiers

```mermaid
flowchart BT
  T1["Tier 1 — Port contract<br/>server face only, no network, no clients"]
  T2["Tier 2 — Deterministic simulation<br/>fake net + fake clock + headless clients<br/>every oracle, thousands of seeds per run"]
  T3["Tier 3 — Real sockets<br/>the ws upgrade path, a few scenarios"]
  T4["Tier 4 — Playwright<br/>two browsers, drag a card, both see it"]
  T1 --> T2 --> T3 --> T4
```

Tier 2 is the heart. It runs in Vitest; a nightly job can spin through many more seeds.

## Golden traces from real play

Record the actions of real sessions (Jess and Evelyn at a table), with timing. Replay them
through Tier 2 against the candidate. Real action mixes catch what the generator's imagination
misses. The same recordings feed the load harness.

> **Q for Jess:** recording at tldraw's wire face gives frames, not actions, and they won't
> replay against the new canvas. Record at the domain level instead (needs a translation from
> tldraw's record changes to actions), or wait until the new canvas emits actions?

@AI: ok this is important! (but not urgent) yeah, we need this instrumentation. How can we get it? ... we don't have to answer that now

## The load harness, briefly

Reuse the Tier 2 client driver, swap the fake socket for real `ws`, and swap the generator for a
workload model:

- A table = 2–4 seats. Most traffic is drag bursts. Presence moves constantly.
- Server actions in bursts at turn starts (that's when cards arrive).
- **Reconnect storm:** every client of every table reconnects within seconds of a deploy.
- **Long tail:** tables never leave the registry today (`rooms.ts`), so run for hours and watch
  memory per table.

Measure: fan-out latency (an action → the last peer sees it), p99 ack latency, memory per
table, CPU per action. Emit OTel spans to Honeycomb `local`, so we read it with the tools we read
prod with.

## If the replacement's server is in another language

The client is ours now, in TypeScript, so the harness stays TypeScript. The oracles don't
change: they read what clients see. What changes is everything that assumed the server lives in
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
  Sim -->|advance clock · seed · quiesce?<br/>server action · read table| Ctl
```

- **The port becomes a protocol.** Server actions are data already, so they cross the
  boundary unchanged.
- **Determinism is a requirement for the new server.** We can't fake another process's clock
  or random numbers from Node, so a candidate ships a sim control face: take a seed, advance a
  clock we drive, answer "are you idle?" so `Quiesce` knows when to stop. Without it, runs stop
  being exact replays, and shrinking gets flaky.
- **The fake network becomes a proxy.** Same queues and faults, sitting between real sockets.
- **Seeds per second drop** by orders of magnitude. The nightly job carries more of the load.
- **Evil servers stay TypeScript.** They test the harness, not the language.

### What any replacement must bring

- A projection of what it holds to `TableState`, for the oracles.
- A sim control face: seeded ids, a clock the harness drives that only moves forward, and an
  answer to "are you idle?"
- A clean refusal of an out-of-date client (objective 8).
- An event to the Spine per domain action (objective 9).

Open for each replacement to decide: detect gaps in the server's sequence and resync, or trust
ws not to drop or reorder frames, the way tldraw does (`FINDINGS.md`, "tldraw trusts ws
completely").
