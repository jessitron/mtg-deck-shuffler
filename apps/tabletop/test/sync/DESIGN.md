# Design: a test harness for replacing tldraw

The steps to build it: `PLAN.md`, next to this file. The harness lives here, in
`apps/tabletop/test/sync/`, until a second ship needs it.

We're replacing all of tldraw: editor, shapes, and sync. Sync is the hard part, and the part that
needs the most testing, so that's what this harness judges. It judges by what clients see, not
by what tldraw does. We build it against tldraw, because it's the only implementation we have,
and it carries over if its checks talk about the objectives below and never about tldraw's
records or frames.

## The sync objectives

What players at different computers need from one shared table. Each says what clients see.

1. **Joining shows the table.** A player who opens or reloads the table sees its current state,
   never an empty or partial table passed off as the real one.
2. **Everyone hears every action.** An action the server accepts, from a player or from the
   server itself (a card arriving), becomes known to every connected client and to the Spine.
3. **One table.** Once the network is quiet, every connected player sees the same table. When two
   players act on the same card at once, either may win; the server corrects the other's client.
4. **Disconnection heals.** A client that drops and comes back catches up on what it missed, and
   the actions it took while away reach the table. A stale or late-closing connection can't take
   a live player's session.
5. **Presence.** Players see each other's cursors. A gone player's presence goes. Presence never
   reaches the Spine.
6. **The Spine hears every action, at least once,** naming its player. The Spine drops
   duplicates.
7. **An out-of-date client is refused cleanly.** It's told to reload, and the table isn't touched.
8. **No flicker.** A client never shows something back in an old state and then forward again.

tldraw fails some of these (`FINDINGS.md`). It can't meet 6: it has no actions, only record
changes. Those checks are pinned as known failures, and the replacement has to pass them.

## Which oracle checks which objective

| Objective                   | Checked by                               | Against tldraw today                                     |
| --------------------------- | ---------------------------------------- | -------------------------------------------------------- |
| 1 · Joining shows the table | Join                                     | Passes                                                   |
| 2 · Everyone hears          | Reference model; the Spine hears         | Every client does; the Spine, see 6                      |
| 3 · One table               | Convergence; metamorphic relations       | Passes, apart from pinned findings                       |
| 4 · Disconnection heals     | Convergence after reconnect; metamorphic | Passes, apart from pinned findings                       |
| 5 · Presence                | Presence                                 | Passes                                                   |
| 6 · The Spine hears         | The Spine hears                          | Fails: only `card.returned` crosses, naming the owner    |
| 7 · Out-of-date refused     | Refusal                                  | Passes                                                   |
| 8 · No flicker              | No flicker                               | Fails on a reconnect that drops a waiting write (pinned) |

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
actions. The harness drives a table through an adapter that offers both faces:

- **Player face:** a client performs an action and reports the table it sees.
- **Server face:** the Tabletop server performs an action (a card arrives from the Shuffler, a
  card returns) and reads the table.

The actions are in `tableFaces.ts`. tldraw's adapter (`tldrawFaces.ts`) compiles them down to
pointer events on an Editor, store writes on a headless tab, and `updateStore` transactions on
the server. The replacement's adapter passes them through. Each adapter projects what it holds to a domain
`TableState` (`tableState.ts`), and the oracles read only that.

```mermaid
flowchart LR
  subgraph harness["Harness"]
    G[Generators<br/>actions + faults]
    O{{Oracles<br/>read TableState}}
  end
  subgraph tl["tldraw adapter"]
    E["Editor under jsdom<br/>+ TLSyncClient"]
    R[TLSocketRoom]
    E <-->|tldraw frames| R
  end
  subgraph nc["Shared tabletop adapter"]
    C[Shared tabletop client]
    S[Table server]
    C <-->|action frames| S
  end
  G --> tl
  G --> nc
  tl --> O
  nc --> O
```

Persistence waits until later: a restart forgets every table.

## The shared tabletop

The replacement speaks actions, in `src/shared/sharedTabletop/` (the table and its actions, the wire),
`src/server/sharedTabletop/` and `src/client/sharedTabletop/`.

- **The server decides and numbers.** Each accepted action gets the next `seq` and goes to every
  tab. A refused one goes back to its player with a reason.
- **A tab shows its own actions at once,** replayed on top of the server's table until the server
  answers. It numbers them and sends the unanswered ones again when it reconnects; the server does
  each once.
- **Each action names its card and which arrival of it,** so an action on a card that left and came
  back is refused, not applied to the new one.
- **It serves beside tldraw.** `/tt/<name>` is its page and `/tt/<name>/connect` its
  websocket. A table has one Spine subscription, which hands each event once to tldraw's room and once
  to the shared tabletop (`spineFeed.ts`). Only a player's action sends to the Spine, so the two copies of a
  table can disagree about where a card lies.
- **The seat comes from the table link's `?seat=`.** The tab keeps it across reloads and takes it out
  of the address bar. The server checks the seat is at this table. A visitor with no seat watches.
- **Only the drop is an action.** While a card is dragged, the others see it move under the cursor: the
  cursor message says which card is held. A lost one costs nothing, and the Spine hears only the drop.
- **A hold lasts until the card moves.** It names the card, its arrival, and where it lay when it was picked
  up. So a drop ends every hold on the card at once, for every tab, and the card never jumps back first.
  Escape, a lost pointer, or a lost connection ends it too, and so does 20 seconds of silence from the tab.
- **A card in a player's hand is theirs.** No one else can grab it, tap it, or open its menu, and it casts a shadow
  for everyone. Their tab stops them, and the server refuses what slips past. When two players grab one card, the
  server gives it to the first it hears of, and the other's hand is empty. The Spine's word still wins over a hold.
- **You can only drop a card that's in your hand, and losing the connection empties the hand.** The server takes a move or
  a return from the player it sees holding the card, and refuses it from anyone else. The tab empties its hand as soon as
  it knows the connection is gone, and nobody can pick a card up until they're back. Then they start over.
- **A dead connection neither end has noticed is the hard case.** The card is still in the player's hand as the server
  sees it. So when the tab dials again, the new connection takes over the hand, and a drop made on the dead one counts,
  once. Only that hand: a second card picked up and dropped on the dead connection is refused, and lies where it was.
  Everything but a drop, a tap say, is sent again after any reconnect.
- **The pointer decides the zone.** The zone under the pointer glows, and it's the zone the Spine hears,
  wherever the middle of the card lies. The move carries the pointer, and the card remembers its zone, so the
  next move starts from the zone this one ended in. A card whose return failed is on the battlefield.
- **The Stack is a source.** Cards arrive there from a hand; nothing can be dropped there. A card on the
  Stack, let go with the pointer still inside it, stays on the Stack. A dropped
  card lies on top of the others.
- **A click is a press that never became a drag.** It means what the player saw at the press: tap, or untap. In a
  graveyard or exile it brings the card to the front instead; the card's zone decides, not where its middle lies.
- **A tap says the state it wants,** not "the other one". Two players who click at once both ask for tapped, and
  it's tapped. The second one changes nothing: the server answers no, with no `seq` and no event. Bringing a card
  to the front works the same.
- **A card has a printed side up, and it is or isn't face down.** Two facts, and no action changes both. Transform
  says which printed side it wants; Turn face down and Turn face up say that. So two players who both choose Transform get
  one transform. A card with no printed back can't be transformed.
- **A face-down card can't be transformed.** It has to be turned face up first. Its menu has no Transform, and the server refuses one
  that was sent just before someone turned the card down. tldraw's table does transform the side underneath.
- **A card's menu holds what a click can't say:** Transform, Turn face down or up, and Tap or Untap, in any zone. A
  right-click opens it, and so does a finger held still. A choice means what the player saw when they pressed it. The
  menu belongs to the card for as long as a hold would: it closes when the card moves or leaves, and when the view does.
  The press that closes it does nothing else. In the middle of a drag there's no menu.
- **A menu lies over its card,** by 12px at least, with a corner at the pointer. When another player's tap turns the card
  away from under it, or most of the card is off the page, a dotted line goes from the menu to the card's middle (`menuSpot.ts`).
- **A seat brings two colors,** as `seat.joined` sends them. Each page makes the title's look from them, and keeps it
  readable (`seatLook.ts`). A playmat whose picture doesn't load gets the default one, or a plain color the sleeve stands out from.
- **A tapped card turns upright when it enters a graveyard or exile,** and its swing plays as it lands. The move does it, in
  `apply`, so every tab agrees. Coming from another graveyard is entering; a nudge within one isn't. The Spine hears only `card.moved`, and the
  contract says what that means: nobody untapped the card. Its sides stay as they were.
- **Otherwise a tap stays with the card** when it's moved, held, or put back after the Spine refused its return. A card that
  comes to the table comes untapped. A tap is no move, so a card its holder taps stays in the hand. Both hold for its two sides too, except that a card
  played face down comes face down.
- **The Spine hears a card brought to the front,** as a physical event. `card.moved` puts a card on top too, so the log
  knows which card lies on which.
- **The Spine hears from the server,** one event per accepted action, in order, sent again under the
  same id until it answers.
- **A returned card is departing** until the Spine has heard. It's in the table every tab is given, in a list of its own,
  so no action finds it. Each page shows it swirl from where it was let go into its library, and turn there; a page that
  has just joined shows it turning. If the Spine refuses the return for good, the card comes back near its library, past any others there, so each
  one shows an edge (`placeForARefusedCard`).
- **The table says when the Spine is behind:** something has waited 4 seconds. Everyone sees the same message, until
  nothing waits, and for 3 seconds at least. A returned card that waits is what it talks about; with none, it's the log.
- **Notices sit in the top left corner,** which is bare table in the opening view, whatever the window's size. Once the player pans or
  zooms, one can lie over a card, and a press goes through it.
- **A message the player must act on is a modal** in the middle of the page, over a table they can't reach. There's one: Reload.
- **For a player who asks for reduced motion, a returned card has no swirl.** It lies in its library, upright and still, until the
  Spine has heard, and then it's gone. The portal under a dragged card is still too.
- **Any reconnect gets the whole table.** A tab that sees a gap in `seq`, in an action or in the
  answer to its ping, reconnects once. If the gap is still there, it says so and the player plays on.
  Each gap is an error in Honeycomb, and so is a retry that didn't help.
- **A reload loses what the server hadn't heard.** The tab holds its unanswered actions in memory.
- **A restarted server has an empty table,** with no seats and no cards, and nothing brings them back: the Spine isn't asked for
  what came before. An open tab reconnects by itself and shows that table, as a reload would. It numbers its actions from what the
  server says it has done (`yourLast`), so the new server takes the next one. Unanswered ones go to it too, and it refuses
  any that name a seat or a card it doesn't have. `sharedTabletopRestart.test.ts` checks this; the generated runs keep one server.

## Do we need a full distributed system to test this?

No. One server, N clients, one process. The distribution lives in the network between them,
and we can fake the network.

**Deterministic simulation testing** (the FoundationDB / TigerBeetle trick):

- Real clients, headless. For tldraw, a real `Editor` under jsdom with a `TLSyncClient`.
- The server under test, in-process.
- A **fake socket** in between that we control: every frame goes into a queue, and the
  simulator decides when (or whether) it's delivered.
- A **fake clock** and a **seeded RNG**.

One seed = one exact replay. A failing seed is a bug report. Same seed, two runs, same frames:
`determinism.test.ts` and `editorDeterminism.test.ts` check that for tldraw, and a replacement
gets the same check.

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

Determinism takes no seam in production code. tldraw draws ids from `crypto` through nanoid, not
`Math.random`; its own `mockUniqueId` pins them. Vitest fake timers cover the timers and `Date`.
`simulation.ts` owns all of it.

## Generating the scenarios

**Model-based property tests** with fast-check's `fc.commands`. Each command is a thing that
can happen at a table. The actions are a basis for judging sync, and they don't wait on the
domain model; more join one at a time.

- **Player actions:** move a card (along a path, or into a zone; on the shared tabletop, also picked up and
  held open across whatever else happens, then dropped or let go), tap it (there, with others' clicks between the press and
  the release, two players clicking one card at once, and two picking one up); paste an image, move
  it, resize it, rotate it, delete it; move the cursor.
- **Server actions:** a card arrives (its owner played it), a card returns.
- **Faults:** `Disconnect`, `Reconnect`, `Reload`, `DelayLink`, `Partition`, `Heal`,
  `DuplicateFrame`, `ClockJump`. (`ServerRestart` joins when persistence does.) Drop and reorder
  inside one connection break what ws promises; tldraw doesn't survive them, by design. The
  realistic faults are races between a client's connections, and late closes.
- **Time:** `Advance(ms)`, `Quiesce` (deliver everything, run all timers).

Shrunk traces read like a game: "ann drags a card, disconnects, reloads."

**tldraw's adapter has a wire layer and a gesture layer.** The wire layer: arbitrary pushes of
puts, patches, and removes, odd shapes of pushes, record types we don't use. The gesture layer
(`tldrawGestures.ts`): Editor input with no action of its own, such as a drag held open across
other commands, a selection box, undo and redo, and the verbs that haven't joined the faces.
That's how the harness finds tldraw's edges, and both live inside that adapter. They don't carry
over; the shared tabletop has no records to put.

fast-check shrinks a failing 400-step run down to the 6 steps that matter. That shrunk trace
is the gift.

**Bias the generator toward the hard places:** two players acting on the same card, a server
action landing mid-drag, reconnect while an action is unacknowledged, a tab offline long enough
to get pruned, a reload while the link jitters.

## Oracles — how we know it's wrong

Several independent oracles, because each catches a different class of bug. Every one reads
domain `TableState`s, never records.

### Convergence (objectives 3, 4)

After `Quiesce`, every connected client's table equals the server's. Cheap; catches most bugs.
It's O1 in the code.

### Reference model (objective 2)

A dumb, obviously correct model of the table. The server's table equals the model with every
accepted action applied, in the order the server accepted them; once quiet, so does every
client's. When two players move one card at once, either order is valid; the model follows the
server's, and Convergence checks the other player's client got corrected. The model reads the
server after each action rather than trusting acknowledgments, because tldraw can apply a push
and lose its result when the session is cancelled. It's O2 in the code.

### Metamorphic relations (objectives 3, 4)

Change the input in a way that shouldn't change the outcome. One game, played two ways, ends at
one table:

- Different latencies and seeds.
- A `Disconnect` + `Reconnect` inserted anywhere (a late close, a new session or not).
- A frame duplicated, either way.
- A frame dropped, or two swapped. ws does neither, and tldraw survives neither; the shared tabletop does.
- Every card and image renamed by a bijection: the same table, renamed.

Each card and image has one owner, and only its owner acts on it, so delivery order can't
legitimately change the ending. The server's cards belong to a seat nobody sits at: a card lands
on the Stack stepped along by how many of its owner's cards sit there already.

These need no knowledge of the correct answer. They're the strongest oracles for a new design,
and they catch what Convergence and the reference model pass: every client agreeing with the
server on a table that lost an action (`FINDINGS.md`, a change set back offline). In the code:
`metamorphic.ts`.

### Presence (objective 5)

Once quiet, every client sees the cursor of every other connected player sharing one, and none
of a gone one. Each session's removal is reported once.

A card in a player's hand is presence too. Once quiet, every client sees each held card in the right
hand, in the right place (`sharedTabletop/hands.ts`; the model keeps who holds what). The model refuses what
anyone else does to a held card.

### No flicker (objective 8)

Checked after every step, not only at quiesce. A client's view of a card goes back to a value it
showed before, then forward again, with no action in between: that's a flicker. To a client, an
action is its player's, or news of another's from the server; an acknowledgment of its own
action is no news. A tab shows all the news it has heard at once, so one change spends it.

A held card has a flicker of its own: back to its old spot when the hold ends, then to where it was
dropped. Checked at every frame a tab hears (`sharedTabletop/hands.ts`).

### The Spine hears (objective 6)

A fake Spine records the events the table sends. Every accepted action shows up at least once,
naming its player. Duplicates pass. The fake checks each event against the real contract, and it
can be down, or lose its answers. In the code: `spineHears.ts`.

### Join and refusal (objectives 1, 7)

A tab's first loaded table equals the server's, on a join and on a reload. An out-of-date client
gets a reload message, and the table is unchanged. In the code: `joinAndRefusal.ts`.

## Prove the harness can fail: evil servers

A harness that never fails proves nothing. Keep a gallery of deliberately broken adapters, and
require each one to fail with a shrunk trace:

| Evil server                                  | Caught by               |
| -------------------------------------------- | ----------------------- |
| Drops actions silently                       | Convergence, reference  |
| Applies stale actions                        | Convergence, reference  |
| Keeps its own actions quiet                  | Convergence             |
| Resends a stale table on reconnect           | Convergence, presence   |
| Talks to a dead connection after a reconnect | Convergence, presence   |
| Shows a joining client an empty table first  | Join                    |
| Keeps presence of the gone                   | Presence                |
| Echoes a player's own action to them as news | No flicker, convergence |
| Says yes and never tells the Spine           | The Spine hears         |
| Lets an out-of-date client in                | Refusal                 |

They're in `evilServers.ts`; the Spine one is in `spineHears.test.ts`. The shared tabletop has a gallery of its
own, `sharedTabletop/evilSharedTabletops.test.ts`, because a wrapper that breaks tldraw's frames can't break the
shared tabletop's. It adds the wrong player told to the Spine, the zone under the card's middle told to it, a card lost when the Spine refuses it, and a
held card that's hidden, never let go, put back before its drop, or dropped by a tap. A drop can count from a hand that's gone, or
be lost when a tab dials again before anyone noticed its connection die. A face-down card can transform. And it adds taps: one taken for a toggle,
kept from the others, told to the Spine the wrong way round, or done where the card should come to the front. A
tapped card can lie sideways in a graveyard, and every refused card can land on one spot. A held
card can be acted on by anyone, given to the last hand that wants it, or left in the hand of a player who's gone. A
returned card can vanish at once, turn on once the Spine has heard, count as heard when the Spine is silent, or be
missing for a joiner. And the message that the Spine is behind can fail to come, or to go.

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

Important, not urgent. It needs instrumentation that records actions, not tldraw frames, in real
play. How to get it is open.

## The load harness

`with-be test/sync/load/load.sh` builds the server, starts it alone, and drives tldraw's sync with
the simulation's clients over real `ws`, all in one driver process. `LOAD_SYNC=shared-tabletop` drives the
shared tabletop the same way, with the client its page uses. `load.run.ts` is the one run; each tabletop has a driver
(`tldrawPlayers.ts`, `sharedTabletopPlayers.ts`).

- A table is 4 seated players. Each drags a card of their own for a second in every three, as often as
  that tabletop's browser says where it is: 30 times a second for tldraw, 20 for the shared tabletop.
- **Arrivals:** every table is dealt a hand of 7, all tables at once, a card every 100 ms. The cards keep
  time by the clock: if each waited for the last, the faster server would get the heavier load.
- **Reconnect storm:** every client drops, and dials again within two seconds, as after a deploy.
- Then more tables, and again. At the end everyone leaves.

What a watcher feels, and what the dragger does:

| Measure        | tldraw                         | The shared tabletop                                   |
| -------------- | ------------------------------ | ----------------------------------------------------- |
| `fan_out`      | a step → the last peer shows it | the same: the last peer draws the held card there     |
| `drop_fan_out` | (the drop is the last step)    | a drop → the last peer has the card on the table       |
| `ack`          | a push → the server's answer   |                                                       |
| `drop_ack`     |                                | a drop → the server's answer                          |

**`fan_out` is the one to compare:** on both it's one step of a drag, from the sync client to the last
peer. Most of tldraw's p99 is its server holding messages for up to 17 ms to send them together. A step that's
skipped counts as seen when a later one shows. Neither includes the browser's drawing. Compare the
server's CPU by percent, not per move: the steps differ in number, and the shared tabletop's CPU also
pays for its drops.

**The Spine is a fake that answers** (`loadSpine.ts`), in the driver process: it takes each event and
broadcasts it on the table's stream, as the real one does. `spine.unheard` is the drops the server accepted
less the events the fake has heard, which is the depth of every outbox together. At the end `load.sh`
prints any events the server took down with it.

The server hands each Spine event to both tabletops, so its memory and its CPU for arrivals hold both copies
of a table, whichever one the run drives.

It also measures the server's CPU and memory, and the driver's own event-loop delay, which says whether the
driver was the bottleneck. A line per phase, and spans to Honeycomb `local` (dataset `mtg-fleet-verify`, root
`sync load run`); `load.sync` on each says which tabletop. The baseline is in `FINDINGS.md`.

## If the replacement's server is in another language

The client is ours, in TypeScript, so the harness stays TypeScript. The oracles don't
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
- A clean refusal of an out-of-date client (objective 7).
- An event to the Spine per accepted action, at least once (objective 6).

- Gap detection: the server numbers its actions, and a client that misses one reconnects once, then
  plays on. tldraw trusts ws not to drop or reorder frames (`FINDINGS.md`, "tldraw trusts ws
  completely").
