# What the sync harness has found

Findings about tldraw's sync server and how the Tabletop uses it. Each one is pinned by a test
in this directory; the test name says `SURPRISE:` where the behavior surprised us. Progress and
open questions are in `REPORT.md`.

## Bugs in production

### The server trusts the session id the client sends

`server.ts` takes `sessionId` from the client's query string, and tldraw's `TLSocketRoom` lets
whichever socket connected last under an id own the session. That combination has two known
faces. A fix waits until the harness has had its shot at card-jump (yak
`session-id-trust`).

1. **A late close kills a reconnected session.** A client reconnects under the same session id.
   The old socket's close arrives after the new connect. tldraw replaces the session but leaves
   its listeners on the old socket, so the late close cancels the *new*, live session. About 5 s
   later it's removed and `onSessionRemoved` fires. Replacing a session doesn't close the old
   socket either. (`tldrawSyncTable.test.ts`)
2. **A stale connection takes the session.** A tab reloads while its link jitters. Its older
   connection reaches the server after its newer one, and the server hands the session to the
   stale socket. The live client's connect reply goes to the dead socket. tldraw's client has no
   timeout waiting for a connect reply, so it waits forever: offline for good. Shrunk trace:
   *ann's link takes 56 ms ± 14; ann reloads the tab ×3.* (`tldrawSyncQuirks.test.ts`;
   `network.ts` option `opensRace` reaches it, off by default.)
3. **A reloaded tab receives its dead predecessor's push_result.** A tab reloads under the same
   session id while the old tab's push is in flight. The server applies the old push and sends
   its result to the new tab. The new tab takes it as the ack of its own write and never resends
   that write, so the table and the other players keep the dead tab's value. Plain jitter found
   it, in `'test'` batching. (`tldrawSyncQuirks.test.ts`; `opensRace` reaches it.)

Any of these may be behind `cards-jump-to-entry-position`. Step 7 turns them on.

### tldraw's Editor crashes when a shape under a drag is removed

Another player's change can crash your Editor, which in a browser means tldraw's crash screen.
(`tldrawEditorQuirks.test.ts`)

1. **The card a drag hovers over is removed.** Ann drags her card over another card, and someone
   removes that card. tldraw's drag-and-drop timer reads the missing shape and throws.
   `cardRemoval` (a card returned to its library) can do this under another player's drag.
2. **An arrow in a dragged selection is removed.** A marquee selects cards and an arrow; the
   server removes the arrow; the next drag move throws in `ArrowShapeUtil.onTranslate`. With
   browser batching, the cards' move in that frame never reaches the server.

### A binding can be deleted on one client only

Ann deletes a shape, and before the server acknowledges it, a binding to that shape arrives.
During the rebase, the Editor's delete side effect removes the binding locally, and that change
is never pushed. The server and the other players keep the binding; ann never converges.
Generated runs with an Editor leave bindings out until this is settled. We don't use bindings
today.

### Server writes that overlap lose updates

`write()` (tldraw's `updateStore`) runs the transaction at once, against the table as it stood
when `write()` was called, and commits a microtask later. Two writes not awaited one after the
other both read the same state; the last put wins. "Is it there yet?" checks don't hold across
them either: both see the record missing, and both put it.

At risk: `addCommanderDamageCounters` (`if (store.get(firstId)) return;` and
`target.damageCounterCount++`) and `ensureStackDrawn`. They're safe only while their callers
await one write before the next. Nobody has audited the callers (yak
`audit-overlapping-server-writes`).

## How tldraw's server behaves

The contract every `SyncTable` adapter must pass is `syncTableContract.ts`. These are the
tldraw behaviors under it that a caller might not expect:

- `write()` runs the transaction immediately, but `records()` sees the change only after the
  returned promise resolves.
- `write` rejects; it doesn't throw. A throwing transaction leaves nothing behind.
- An invalid record, an unknown record type, or a patch of a missing record fails the whole
  write, including earlier puts in it. Deleting a missing id does nothing.
- Inside a transaction, `get`/`getAll` see the transaction's own puts and deletes. `getAll`
  lists new puts first, so `.find()` order changes.
- `records()` returns frozen objects, outside production mode.
- A fresh table holds `document:document` and `page:page`.
- `connect` counts a session before the client says hello. Connecting again under the same id
  replaces the session.
- A client silent for 20 s is cancelled (its socket closed) and removed about 5 s later. Clients
  must ping. A socket that never says hello is dropped after about 10 s.
- After a hang-up, a session still counts for about 5 s. Then `onSessionRemoved` fires once, with
  the right `numSessionsRemaining`.
- tldraw can commit a push and lose its push_result: results are debounced, and the buffer is
  dropped when the session is cancelled. So a client can't tell every commit from its acks, and
  O2 reads the server instead.

### tldraw trusts ws completely

A dropped or reordered server-to-client frame leaves that client wrong for good. Patches carry
`serverClock`, but nothing checks for gaps. ws doesn't drop or reorder within a connection, so
this is by design. Duplicated frames are harmless. (`tldrawSyncQuirks.test.ts`)

**Open for each replacement:** detect gaps and resync, or trust ws the way tldraw does. Either
passes the harness as long as drop and reorder stay pinned tests, not properties.

## What it takes to simulate tldraw

- **`TLSyncClient` runs headless.** A plain `Store` with our schema and a fake socket. No
  React, no DOM, no jsdom.
- **Ids are the only nondeterminism that escapes** fake timers. nanoid draws from `crypto`, and
  `connectRequestId` reaches the wire. tldraw's own `mockUniqueId` pins it. tldraw never calls
  `Math.random` on these paths.
- **Under Vitest, tldraw turns its batching off**: every store change is its own push. A browser
  batches to the next animation frame, at most 30 pushes a second. The harness forces browser
  batching by default (`'browser'`); `'test'` mode stays available. Batching mode belongs to the
  whole run, not one client: the store's history reactor uses a module-level scheduler.
- **The clock must never rewind** within a worker. That module-level scheduler remembers its last
  flush time; rewind the clock and it never flushes again.
- **Time advances in small steps with frames delivered between.** One big jump trips the client's
  health check, and it resets the connection.
- **The wire carries more than put/patch/remove.** Text growth sends an `append` patch op. The
  browser chunks big messages with sync-core's `chunk()`.
- **Throughput:** about 240 wire-op runs a second per worker (30 commands, 15 s of simulated
  time each), and 100–120 with a real Editor in the run. tldraw passed about 20,000 wire-op runs
  and 10,000 mixed runs, in both batching modes.
- **A real Editor runs under jsdom**, driven through `@tldraw/driver`. It needs
  `initialState: "select"`, a viewport and camera set by hand (jsdom lays nothing out), mounting
  one timer turn after load, and animation frames on the simulated clock.
- **An Editor puts clock time on the wire:** presence `lastActivityTimestamp`. Determinism holds
  for clock readings measured from the run's start.
- **"Are you idle?" reads a private tldraw field**: the client's sync frame queue. A client alone
  at the table syncs once a second, not every frame.

Those controls (seeded ids, a forward-only clock the harness drives, idle detection) are the spec
for the sim control face a replacement must bring (`DESIGN.md`).
