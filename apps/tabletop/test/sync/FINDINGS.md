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

4. **A reloaded tab shows an empty table.** With racing connections, a reloaded tab receives its
   predecessor's connect reply. tldraw counts any message as "loaded", so `useSync` mounts the
   table on an empty store. Then the predecessor's late close cancels the new session. The table
   stays empty until the redial, about 2 s later. (`tldrawSyncQuirks.test.ts`)
5. **A live tab goes deaf.** An older connection's open reaches the server after the newer one
   already has its connect reply. The live tab stays connected, but the server sends to the
   stale socket. It hears nothing for 10–20 s, until tldraw's health check redials, and shows
   a pruned session's presence meanwhile. (`tldrawSyncQuirks.test.ts`)

### Caught: three paths to `cards-jump-to-entry-position`

All pinned in `cardsJumpToEntryPosition.test.ts`, which passes while the bugs live. **None is
proven to be the prod path:** the one occurrence still in Honeycomb (below) fits none cleanly.

**1. A stranded tab, then a reload.** Face 2 above. Ann's reconnects race and the server hands
her session to a stale socket. Her tab looks online but waits forever for a connect reply; her
moves stay speculative and are never sent. She reloads, and the cards she moved are back where
they landed on the Stack. No "card moved by remote change" span, because a reload is a fresh
load. The `session-id-trust` fix should turn this test red. Shrunk trace: *ann goes away; ann
picks up card0; ann's link becomes 20 ms ± 5; ann drags 1 point; ann comes back; ann goes away;
cy goes away, and the server hears it 2161 ms late; ann's tab is stranded, and she reloads it.*
Replay against `cardJumpHunt.test.ts -t "test batching"` with `forgiveStuckTabs` off:
`SYNC_REPLAY='{"seed":1135864168,"path":"298:0:3:4:8:9:13:14:4:13:15:15:17:15:15:14:14:14:14:14:17:14:14:15:17:16:17:17:16:16:16:17:16:17","replayPath":"CADAFAIACACAjA/////F:VV9D"}'`

**2. A crashed Editor, then a reload.** Ann grabs a card just as the server removes it (returned
to its library); the drag-and-drop timer throws (Editor crash below). The crash marks the store
possibly corrupted, and `TLSyncClient` sends nothing from a corrupted store. Alone at the table
(1 sync a second), her whole drag is lost; with others present, only the last frame. On reload
the card is where it arrived. In a browser she'd see tldraw's crash screen first.

**3. A flicker on reconnect, no reload.** Everyone's network drops; ann drops a card. Her last
write (`onTranslateEnd` nudging the card on top) waits for the next frame, and the connect reply
lands first. `didReconnect` puts the store back as the server has it and re-applies the changes
the sync client holds, which leave out the waiting write. The card snaps back to where it
arrived, then returns when the server acknowledges the write: one round trip, tens of
milliseconds. Prod-shaped, but too brief for a player to report as cards returning to the
Stack, unless something keeps the write from being acknowledged.

The prod-shaped hunt (whole table drops at once, outages past the idle prune) is opt-in:
`SYNC_PROD_SHAPE=1` on `cardJumpHunt.test.ts`. It still finds unpinned paths, such as an echo
regression on a removed card's `meta.zone` after two quick drops, and its long runs outlast the
test timeout when shrinking (`SYNC_NO_SHRINK` reports unshrunk).

#### Against prod: the 2026-12-07 "stack glitch" doesn't fit

The older incidents are past Honeycomb retention. The one left, a diagnostic report "stack
glitch" at 2026-12-07 04:40:43Z on table `dog10-2d5e6947`, differs from the harness path:

- **Both** tabs dropped within 5 s of each other, twice, and the server pruned both sessions in
  one tick. That looks like a shared network or ingress hiccup, not one player's link.
- Each tab's second reconnect arrived while its old session was still registered
  (`sessions_before 2`): the precondition for faces 1 and 2. `ws connect` carries no session id,
  so the race can't be proven.
- No tab reloaded and no tab got stranded; moves flowed both ways afterwards.
- One player's offline moves reached the other tab with no "card moved by remote change" span.
  Atraxa later turned up at a new position nobody saw arrive, maybe through a full-store reset on
  reconnect, which the `updated` listener doesn't see.

What would settle the next one is in yak `card-jump-telemetry`.

### tldraw's client loses changes it squashes away

All pinned in `tldrawSyncQuirks.test.ts`; each leaves a client wrong for good or lose a write.

1. **A revert made offline is lost.** A push is in flight; the client goes offline and reverts
   the change (an undo, or a put then a remove). tldraw squashes the two into nothing. On
   reconnect the server's copy of the first change wins: the card comes back tapped, the removed
   record comes back. Both batching modes.
2. **A field set back before send is never sent.** In browser batching, a field set back to its
   pre-rebase value while the push waits for the next frame cancels out in `unsentChanges`. The
   client never converges. Plain O1 found it, with no faults in the run.
3. **A put made offline vanishes when the connect reply beats the next frame.** Ann puts a
   record while offline; the server puts the same record. Her reconnect's reply lands before her
   next frame. `didReconnect`, unlike `rebase`, doesn't flush the store's pending history, so the
   reply overwrites her copy, and her put goes out afterwards as a fresh add. The server
   rebases it; undoing the speculative add removes the record on ann's side, and the rebase
   patch has nothing to land on. Ann lacks the record for good. Browser batching only.
   `didReconnect` is the research note's old suspect, and this path needs no reload. Generated
   offline edits flush at once, so the properties leave this case to its pinned test.

4. **A record moved offline after the server removed it comes back.** Its move waits out the
   connect reply, and the card returns on that tab for good. It shows through an Editor too: a
   multi-card drag offline while one card goes back to its library. O1 and O5 set this path
   aside as pinned.

All four are a change waiting (for a frame, or for an ack) while the server's state arrives.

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
- **O5 counts a tab's own write twice**: once locally, once when the server commits it. Without
  that, a tab that briefly loses its own write and gets it back reads as time travel. The cost:
  O5 can miss one flicker back to a value the tab wrote itself, which is how the lost revert
  slips past it. Its own test pins that one.
- **A reload's grace starts at the connect reply.** O5 lets a reload lose a write made in its
  last 3 s over a working network. For a write made offline, the 3 s start when the tab could
  send it: at its connect reply, not at the write. A tab waiting on a reply the server sent to a
  stale socket isn't reconnecting, so its clock runs, and card-jump path 1 still counts. The
  pinned card-jump tests wait those 3 s before reloading.
- **"Are you idle?" reads a private tldraw field**: the client's sync frame queue. A client alone
  at the table syncs once a second, not every frame.

Those controls (seeded ids, a forward-only clock the harness drives, idle detection) are the spec
for the sim control face a replacement must bring (`DESIGN.md`).
