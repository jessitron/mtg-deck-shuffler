# Sync harness: progress report

The supervisor writes here; Jess and the supervisor work through it together. Delete what's
settled.

## Step 1 landed: the `SyncTable` port

- The port and the tldraw adapter are in `src/server/syncTable.ts`. The schema is in
  `src/server/tableSchema.ts`, so the harness can import it without pulling in the room registry.
- The methods use our names: `connect`, `write(tx)`, `records()`, `activeSessionCount()`.
  `records()` returns plain records, not tldraw's `RoomSnapshot`.
- **The port is the five operations, plus one thing to know.** Server writes read before they
  write: `cardRemoval` calls `getAll()` and `tableFurniture` calls `get()`, both inside the
  transaction. When server writes become data (put / patch / remove), those reads move outside the
  transaction or become preconditions.
- `connect` takes tldraw's `WebSocketMinimal` type. That's fine while we keep tldraw's wire
  protocol.
- All tests passed: vitest, the root `npm test`, and `verify.sh`.

## Spike: `TLSyncClient` runs headless

A throwaway spike, run outside the repo, proved it: no React, no DOM, no jsdom. A plain `Store`
with our schema and a hand-rolled socket pair were enough. One client reached the same state as
the server.

**What escapes our control** (PLAN.md step 4 says to bring this to you):

1. **`uniqueId()` escapes fake timers.** nanoid draws from `crypto`, not `Math.random`, and the
   id reaches the wire in every `connect` frame. tldraw's own `mockUniqueId` pins it. Step 4
   confirmed this is the only escape.
2. **Under Vitest, tldraw turns off its own batching.** `NODE_ENV=test` makes its frame scheduler
   send every store change as its own push. A browser batches changes to the next animation frame
   and pushes at most 30 times a second. So a test-mode drag sends different frames than a
   browser does.
3. **Forcing browser batching back on exposes a leak.** We can force it on with a
   `requestAnimationFrame` stub. But the scheduler is module-level state that remembers the last
   flush time. If the fake clock rewinds between seeds, the second run stalls and never pushes.
   The fix is a clock that only moves forward for the whole worker, or one process per seed.
4. **Time has to advance in small steps, with frames delivered between steps.** One big jump
   trips the client's health check, and it resets the connection.

So far, the spec for a replacement's sim control face: seeded ids, a clock that only moves
forward, a seeded `Math.random`, and idle detection.

### Decision for you: which batching mode is the default?

- **`'browser'`** (forced animation-frame batching) sends what real clients send. The card-jump
  bug may depend on batching. It costs us a clock that never rewinds.
- **`'test'`** (tldraw's default under Vitest) is simpler, but every change is its own push.

I told step 3 to support both and default to `'browser'`. Say the word if you want otherwise.

## Step 2 landed: the port's contract tests

`test/sync/syncTableContract.ts` takes a factory, so a second adapter runs the same suite.
Server writes are data now (`serverWrite.ts`: put / patch / remove). tldraw passes. It also
turned up two production findings.

**1. A late close kills a reconnected session.** When a client reconnects under the same session
id and the old socket's close arrives after the new connect, tldraw cancels the *new* session.
About 5 s later the session is removed. `server.ts` takes the session id from the client's query
string, so this can happen in prod. It's a new lead on the card-jump bug.

**2. Server writes that overlap lose updates.** tldraw runs the transaction against the table as
it stood when `write()` was called, and commits a microtask later. Two writes not awaited one
after the other both read the same state; the last put wins. `addCommanderDamageCounters` and
`ensureStackDrawn` check whether a record exists before they put it, so they're safe only if
their callers await. Nobody has audited the callers yet.

Smaller semantics, all pinned in tests: a client silent for 20 s gets cancelled; a socket that
never says hello is dropped after 10 s; `records()` sees a write only after it resolves.

## Step 3 landed: one headless client

`headlessClient.ts`, `simulatedTime.ts`. A client puts a card, the server moves
it, the client converges. It passes in both batching modes. A test pins the difference between
the modes: three changes in one frame make 1 push in `'browser'` mode and 3 in `'test'` mode.

Notes for later steps, now in PLAN.md: the client sends an `append` patch op, which the wire-op
generators must cover; big pushes are chunked in the browser; batching mode is per run.

### Question: fix the late-close bug now, or let the harness find it?

Step 5 found a second face of this bug (below); same question. If the late close is behind card-jump, fixing it now erases the telling sign before step 7 can
catch it. I'd wait: write it up as a yak, and fix it once the harness shows the shrunk trace.
The overlapping-writes audit doesn't touch the telling sign, so it can be a yak to work now.
OK?

## Step 4 landed: tldraw replays itself frame for frame

`simulation.ts`: `startSimulation({ seed, batching })` seeds `Math.random` and tldraw's ids, and
drives the clock. Two clients, drags, a server write mid-game, 12 s of pings: two runs on one seed
match on every frame, in both batching modes. A different seed differs (so the check isn't
vacuous). The second run starts 12 s later in clock time and still matches, so no frame carries a
wall-clock value.

- tldraw called `Math.random` zero times. The seeded RNG is for the simulator's own choices.
- A run takes about 3 ms: roughly 300 runs a second per worker, before generators and oracles.

## Step 5 landed: a simulated network, generated runs, O1 and O2

`network.ts`, `clientEndpoint.ts`, `simulatedTable.ts`, `tableCommands.ts`, `referenceModel.ts`.
fast-check generates about 30 commands per run: edits to cards and to shapes we never use, big
pushes, server writes, presence, partitions, reloads, and reconnects under the same or a new
session id. Every run must converge (O1), and the server must match the reference model after
every push (O2). A scratch evil server that swallowed one push failed both oracles.

- **tldraw passed about 20,000 runs** in both batching modes, on a network that keeps ws's
  promises, and with duplicated frames.
- **Speed:** about 275 runs a second per worker. The default suite runs 400 per property (6 s).
  `SYNC_SEEDS=50000` takes about 12 min, for a nightly job. `SYNC_REPLAY` replays a failure.

**Finding: a stale connection takes the session.** Shrunk to: *ann's link jitters; ann reloads
the tab three times.* When a tab's older connection reaches the server after its newer one, the
server hands the session to the stale socket. The live client never gets a connect reply and has
no timeout, so it waits forever. Same root as the late-close finding: the server trusts the
session id the client sends. It's off by default in generated runs so they can find other
things; step 7 turns it on.

**Finding: tldraw trusts ws completely.** A dropped or reordered server-to-client frame leaves
that client wrong for good; nothing checks for gaps in `serverClock`. ws doesn't drop or reorder
within a connection, so this is by design. Pinned as tests.

### Question: should a replacement notice gaps?

Patches carry `serverClock`. A replacement could detect a gap and resync, or trust ws the way
tldraw does. I lean toward trusting ws for phase one; the harness demands gap detection only if
we make drop and reorder into properties.

## In flight

- **Step 6:** domain ops (drag, tap, undo) through a real tldraw `Editor` under jsdom.
