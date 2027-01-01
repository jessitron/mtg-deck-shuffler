# What the sync harness has found

Findings about tldraw's sync server and how the Tabletop uses it. Each one is pinned by a test
in this directory; the test name says `SURPRISE:` where the behavior surprised us. Progress and
open questions are in `REPORT.md`.

## Bugs in production

### Two paths that put a card back where it arrived

Both pinned in `cardsJumpToEntryPosition.test.ts`, which passes while the bugs live. A third
path, through racing reconnects, would strand the tab under tldraw's session handling; the same
file pins that the move survives (session ids, below).

**1. A crashed Editor, then a reload.** Ann grabs a card just as the server removes it (returned
to its library); the drag-and-drop timer throws (Editor crash below). The crash marks the store
possibly corrupted, and `TLSyncClient` sends nothing from a corrupted store. Alone at the table
(1 sync a second), her whole drag is lost; with others present, only the last frame. On reload
the card is where it arrived. In a browser she'd see tldraw's crash screen first.

**2. A flicker on reconnect, no reload.** Everyone's network drops; ann drops a card. Her last
write (`onTranslateEnd` nudging the card on top) waits for the next frame, and the connect reply
lands first. `didReconnect` puts the store back as the server has it and re-applies the changes
the sync client holds, which leave out the waiting write. The card snaps back to where it
arrived, then returns when the server acknowledges the write: one round trip, tens of
milliseconds. O5 sets this flicker aside as pinned.

### A card going back to its library

A player drags a card onto its library; the tab animates it away, asks the server to tell the
Spine, and deletes the card once the Spine says yes (`cardSwallow.ts`). Anyone can drag anyone's
card, onto its owner's library. All pinned in `spineHears.test.ts`:

1. **The Spine hears the wrong player.** `card.returned` names the library's owner, whoever
   dragged. A tab doesn't know which player is at it (yak
   `cardreturned-names-the-player-who-dragged-the-card-60xm`).
2. **A reload mid-swallow leaves an invisible card,** a 1×1 shape at opacity 0. The server
   still counts it as on the table, so that card can't arrive again.
3. **A lost answer makes two events.** The Spine records the return and its answer gets lost; the
   card stays, and dragging it again sends a second event with a new id. The Spine can't tell
   it's a duplicate.
4. **A slow swallow takes the card's next arrival.** The card goes back, is played again, and the
   first swallow then deletes it. The Spine never hears. Dragging a card twice before the first
   swallow ends does the same.
5. **So does a delete sent again on reconnect,** when the tab never heard it acknowledged.
   Generated play found it after 3,568 games.
6. **Undo brings back a card the Spine heard go back.**

The Spine hears of no other action: not a move, a tap, or an image. All of these leave with
tldraw: they come from the tab, not the server, owning the return.

### tldraw's client loses changes it squashes away

All pinned in `tldrawSyncQuirks.test.ts`; each leaves a client wrong for good or lose a write.

1. **A change set back offline is lost, field by field.** A push is unacknowledged; the client
   goes offline and sets a field back to where it was before that push (an undo, a put then a
   remove, a move to a spot that shares a coordinate with the old one). tldraw squashes its
   unacknowledged changes into one diff, the field drops out, and the reconnect replays the rest
   of the diff field by field. The server's copy of the first change wins for that field: the
   card comes back tapped, the removed record comes back, and a card moved to a playmat, then
   to the Stack, lands at the playmat's x and the Stack's y. Every tab agrees, so O1, O2 and O5
   pass; the metamorphic relations catch it, and set it aside as pinned
   (`metamorphic.test.ts`). Both batching modes. Going offline first isn't needed: ann taps a
   card and untaps it, her connection blips before the server hears of the untap, and the card
   stays tapped.
2. **A field set back before send is never sent.** In browser batching, a field set back to its
   pre-rebase value while the push waits for the next frame cancels out in `unsentChanges`. The
   client never converges. Plain O1 found it, with no faults in the run.
3. **A put made offline vanishes when the connect reply beats the next frame.** Ann puts a
   record while offline; the server puts the same record. Her reconnect's reply lands before her
   next frame. `didReconnect`, unlike `rebase`, doesn't flush the store's pending history, so the
   reply overwrites her copy, and her put goes out afterwards as a fresh add. The server
   rebases it; undoing the speculative add removes the record on ann's side, and the rebase
   patch has nothing to land on. Ann lacks the record for good. Browser batching only.
   This path needs no reload. Generated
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
3. **A card in a dragged selection is removed.** Ann drags two cards; someone returns one to its
   library mid-drag. When she lets go, tldraw calls each moved shape's `onTranslateEnd` with no
   current shape for the removed one, and `MtgCardShapeUtil.onTranslateEnd`'s zone check reads
   it and throws. The fix is ours (`cardZoneEntry.ts`), not tldraw's.

A crashed Editor's store is possibly corrupted, and `TLSyncClient` sends nothing from it, presence
included: after a reconnect, the others never see that tab's cursor again. O1 and the presence
check set crashed tabs aside; the player reloads.

### A binding can be deleted on one client only

Ann deletes a shape, and before the server acknowledges it, a binding to that shape arrives.
During the rebase, the Editor's delete side effect removes the binding locally, and that change
is never pushed. The server and the other players keep the binding; ann never converges. In
the pinned test neither end of the binding is on the table, so the domain view has no place for
it and O1 can't see it; the test reads records.
Generated runs with an Editor leave bindings out until this is settled. We don't use bindings
today.

### Server writes that overlap lose updates

`write()` (tldraw's `updateStore`) runs the transaction at once, against the table as it stood
when `write()` was called, and commits a microtask later. Two writes not awaited one after the
other both read the same state; the last put wins. "Is it there yet?" checks don't hold across
them either: both see the record missing, and both put it.

At risk: `addCommanderDamageCounters` (`if (store.get(firstId)) return;` and
`target.damageCounterCount++`) and `ensureStackDrawn`. They're safe only while their callers
await one write before the next.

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
- `connect` counts a session before the client says hello.
- A client silent for 20 s is cancelled (its socket closed). Clients must ping. A socket that
  never says hello is dropped after about 10 s. A cancelled session whose socket never reports
  its close is removed about 5 s later.
- tldraw can commit a push and lose its push_result: results are debounced, and the buffer is
  dropped when the session is cancelled. So a client can't tell every commit from its acks, and
  O2 reads the server instead.

### Session ids: tldraw gives a reused id to the latest socket

tldraw's client sends its tab id as `?sessionId=`, and it survives reloads and reconnects, so
one tab's connections share it. `TLSocketRoom` lets the latest socket to connect under an id own
the session, keeps the session about 5 s after its socket closes, and leaves the old socket's
listeners on. When a tab's connections race, that hands its session to the wrong socket
(`tldrawSyncTable.test.ts` pins `TLSocketRoom` on its own):

1. **A late close kills a reconnected session.** The old socket's close, arriving after the new
   connect, cancels the new, live session. Replacing a session doesn't close the old socket.
2. **A stale connection takes the session.** A tab reloads while its link jitters; its older
   connection reaches the server last and gets the session. The live tab's connect reply goes to
   the dead socket, and tldraw's client waits for it forever.
3. **A reloaded tab receives its dead predecessor's push_result**, takes it as the ack of its own
   write, and never sends that write.
4. **A reloaded tab shows an empty table.** It receives its predecessor's connect reply, and
   tldraw counts any message as loaded.
5. **A live tab goes deaf.** The server sends to a stale socket until tldraw's health check
   redials, 10–20 s later.

Our `SyncTable` never passes the client's id to tldraw. It names a session for each connection
and ends it when that socket closes, so a dead connection can't take or end a live one, and a
reconnecting tab leaves no lingering presence. `server.ts` records the tab id as
`tldraw.tab_id` and the session as `sync.session_id`. The harness's connections race;
`racingConnections.test.ts` keeps each face's shrunk trace and checks that the tab heals.

### tldraw trusts ws completely

A dropped or reordered server-to-client frame leaves that client wrong for good. Patches carry
`serverClock`, but nothing checks for gaps. ws doesn't drop or reorder within a connection, so
this is by design. (`tldrawSyncQuirks.test.ts`)

A duplicated client-to-server frame gets a second `push_result`. The client throws ("not at the
front of the queue") and resets its connection. The tables still converge, but the reset is a
disconnect, and a change set back while it lasts is lost (above; `metamorphic.test.ts`).

The replacement numbers its actions and detects gaps (`DESIGN.md`). For tldraw, drop and reorder stay
pinned tests, not properties.

## The load baseline

From `load/load.sh` on Jess's laptop, server and driver on one machine, no other tests running. tldraw / the shared
tabletop:

| Tables | Players | A drag's step → last peer, p50 | p99            | Our drop → last peer, p99 | Arrival p99  | Reconnect p99 | Server CPU, dragging | Memory       |
| -----: | ------: | -----------------------------: | -------------: | ------------------------: | -----------: | ------------: | -------------------: | -----------: |
|      1 |       4 |                   1.5 / 0.4 ms |  19.4 / 3.8 ms |                    4.2 ms | 6.7 / 6.1 ms |  7.1 / 7.2 ms |          3.8 / 2.3 % | 180 / 202 MB |
|     10 |      40 |                     2 / 1.1 ms |  20.2 / 4.2 ms |                    4.5 ms | 9.8 / 9.3 ms |  8.2 / 9.9 ms |          9.9 / 6.9 % | 228 / 182 MB |
|     40 |     160 |                   1.7 / 1.7 ms |  19.1 / 5.3 ms |                    5.2 ms | 15 / 12 ms   |  7.2 / 8.4 ms |        15.6 / 14.8 % | 229 / 230 MB |
|     60 |     240 |                     2 / 2.2 ms |  19 / 7 ms     |                      7 ms | 16 / 16 ms   |   7 / 12 ms   |          19 / 18.5 % | 297 / 302 MB |

The last row is the median of four runs of each, alternating. Across them the step's p99 ran 18.8 to 19.2 ms for tldraw and 6.4 to 8 ms
for the shared tabletop.

- **The shared tabletop shows a drag sooner.** Most of tldraw's 19 ms is its server holding messages to send
  them together.
- **Each step costs our server more.** The CPU is the same, but the shared tabletop takes 20 steps a second to
  tldraw's 30, and tells the Spine of its drops: 0.12 ms of CPU a step, to tldraw's 0.09.
- **Reconnecting is slower at p99** at 60 tables: 8.5 to 13 ms, to tldraw's 6.7 to 10.7. The p50s match. We
  haven't looked into why.
- **Arrivals match,** and the runs spread widely: 13 to 17 ms for tldraw, 15 to 25 for the shared tabletop.
- **We didn't find either one's ceiling.** No move or drop went unseen, no drop was refused, and the Spine heard every one.
- **Memory comes back on the shared tabletop** once everyone leaves, from about 300 MB to 190, with 165 before any
  table. On tldraw it stays at 300 for the 20 s we watch. Node holds on to freed memory, so this run can't say how
  much the abandoned tables keep.
- The tables are small (a few cards each) and the network is localhost, so these are the server's
  costs, not what a player feels.

## Does the harness fit something that isn't tldraw?

Half of it did as written. The shared tabletop took over the simulated network and clock, generated play, the
faces, convergence, presence and flicker by supplying a `HarnessTable` (`harnessTable.ts`). Three
parts were tldraw's shape underneath, and the shared tabletop has its own: the reference model reads frames
off the wire, the Spine check follows a swallow that starts in a tab, and the metamorphic player
sets aside bugs only tldraw has.

One check was blind until a broken server showed it. The flicker check asks the adapter which frames
are news, and the shared tabletop's first answer called every welcome news, which excused any flicker a
reconnect caused. **An adapter's `isNews` can switch the flicker check off,** so each adapter needs a
broken server that flickers.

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
  time each), and about 50 for the main property test (an Editor and two headless tabs acting
  through the faces, up to 60 commands, about 15 s of simulated time each). A metamorphic run
  plays a game twice, headless: about 200 runs a second. tldraw passed about 20,000 wire-op runs,
  10,000 mixed runs, and 16,000 metamorphic runs, in both batching modes.
- **An action on a card is a gesture on whatever shows at the pointer.** The adapter presses
  where tldraw's hit test finds the card (`visiblePoint`); a card covered all over has nothing to
  act on. A click soon after another is a double-click, so the adapter waits it out. A click in
  a graveyard or exile raises a card, so the adapter taps from the card menu there. A pasted
  image file needs its size read, which jsdom can't, so paste writes what tldraw's handler would.
- **A real Editor runs under jsdom**, driven through `@tldraw/driver`. It needs
  `initialState: "select"`, a viewport and camera set by hand (jsdom lays nothing out), mounting
  one timer turn after load, and animation frames on the simulated clock.
- **An Editor puts clock time on the wire:** presence `lastActivityTimestamp`. Determinism holds
  for clock readings measured from the run's start.
- **O5 learns of other players' actions from frames.** To a tab, an action is its user's write
  or news: a frame that carries a patch, a rebase, or a connect reply with changes to the table.
  An acknowledgment of its own write isn't news, and neither is presence. That reads tldraw's
  wire format; a replacement's adapter says what news looks like on its wire.
- **O5 reads each tab after every step.** A change made and undone inside one step goes unseen.
  A test that needs a tab's view right after its user's write reads the tabs then, as the flicker path's
  test does after the drop.
- **"Are you idle?" reads a private tldraw field**: the client's sync frame queue. A client alone
  at the table syncs once a second, not every frame.

Those controls (seeded ids, a forward-only clock the harness drives, idle detection) are the spec
for the sim control face a replacement must bring (`DESIGN.md`).
