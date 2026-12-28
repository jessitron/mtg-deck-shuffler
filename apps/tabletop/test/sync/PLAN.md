# Plan: a sync harness to judge tldraw's replacement

The design is in `DESIGN.md`, next to this file; what the harness has found is in `FINDINGS.md`.
This file holds the steps. Delete each step's section once it's done; git keeps the story.

We're replacing all of tldraw: editor, shapes, and sync. The new canvas speaks in the domain's
actions (`../../domain/`), and each one reaches the Spine as an event. The harness judges the new
sync by what sync is for, not by tldraw's protocol.

We build against tldraw, because it's the only implementation we have. The tests convert to the
new protocol cheaply if they talk about objectives, not about tldraw. So:

- **Oracles read the table, not records.** Each client's view is projected to a domain
  `TableState` (`tableState.ts`): which cards are where, tapped or not, which face up, with what
  counters and notes. tldraw's records stay inside its adapter.
- **Generators speak actions,** through the player face and the server face (`tableFaces.ts`);
  domain verbs join one at a time. tldraw's gestures and wire ops (put, patch, remove) are its
  adapter's detail.

## Where we are

The harness checks all eight sync objectives in `DESIGN.md`, catches every evil server in its
gallery, and has a load baseline. It's ready to judge a replacement.

```mermaid
flowchart TD
  H["The harness: simulation, oracles, fake Spine,<br/>evil servers, real sockets, load baseline ✓"] --> S
  S["First slice: sync, no pixels<br/>move a card, return a card"] --> V
  V["Draw it, then the rest of the verbs,<br/>one at a time"] --> R(["tldraw is gone"])
  H --> L["A load run that lasts hours"]

  HERE{{"📍 you are here"}} -.-> S

  classDef here fill:#ffd54f,stroke:#e65100,stroke-width:3px,color:#000
  classDef done fill:#c8e6c9,stroke:#2e7d32,color:#000
  class HERE,S here
  class H done
```

## First slice: sync, no pixels

A table server and a headless client that speak two actions: _move a card_ and _return a card to
its library_. Cards arrive from the server. The simulation judges it; drawing follows as soon as
it passes. Sync is the hard part, and _return a card_ exercises every objective, the Spine
included.

It plugs into the harness by supplying the two faces (`tableFaces.ts`: a player acts, the server
acts), a projection to `TableState`, and an event to the Spine per accepted action.
`DESIGN.md`, "What any replacement must bring", has the full list.

**What the harness says the slice needs from day one,** because tldraw can't give it to us:

- **Actions on the wire.** tldraw sends squashed record changes, and loses a player's action when
  it's set back around a disconnect. A log of actions, each acknowledged by id, can't lose one
  that way.
- **Who is acting.** A Tabletop tab doesn't know which player is at it, so the Spine hears that
  Ann returned a card Bo dragged. Every action has to name its player (yak
  `cardreturned-names-the-player-who-dragged-the-card-60xm`).
- **The server tells the Spine.** Today the tab asks the server to tell the Spine, waits, then
  deletes the card itself. Most of the library bugs in `FINDINGS.md` live in that gap.

**How a tab learns its player:** the Spine's table link ends in `?seat=<seatId>`. The client names
that seat when it connects, and the server checks that the seat is at this table. When there's a
browser, the tab remembers its seat across reloads and takes `?seat=` out of the address bar, so a
copied address can't make one player act as another.

**A visitor with no seat watches.** The server refuses their actions on cards. When the canvas has
drawing and pasted images, visitors can do those.

**A tab checks that it missed nothing.** The server numbers its actions. A tab that sees a gap
reconnects once and gets the whole table. If that doesn't fix it, the player keeps playing. Every gap
is an error in Honeycomb, and one the retry didn't fix is a second error.

**The Spine hears one event when a card moves,** `card.moved`, with the spot and the zone before and
after. `significance` says `domain` when the zone changed and `physical` when it didn't. That's a
guess: a card can cross zones and mean nothing, or move within one and mean something. The zones on
the event let a reader judge again. Bare table counts as battlefield, like a playmat: a move between
the two is `physical` (a guess, in `BRIEFING.html` for Jess to check).

**Where it is:** the harness is table-neutral. `harnessTable.ts` is what generated play and the oracles
need of a table, and tldraw's `SimulatedTable` is one. Next: the contract, the canvas itself, then its
adapter in `test/sync/canvas/`. The full plan is the yak's `plan` field.

- **Expect:** it passes every oracle, including the ones tldraw fails.
- **Learn:** whether the harness's seam holds for something that isn't tldraw.

## Before the canvas goes live

- `scripts/is-anyone-playing.mjs` and the "Who is playing?" board count events only tldraw's client
  sends. They have to count the canvas's actions, or a deploy can land in the middle of a game.
- A tab reports gaps through `logError()` too, so a gap shows even when the tab never reconnects. A
  Honeycomb trigger fires on it.
- The ws endpoint gets a connect span and a session-ended log. Shutdown logs the events the Spine
  hasn't heard yet.
- Decide what a player sees while the Spine is down: a returned card is off the table, and the
  Shuffler doesn't have it yet.
- Check what each Spine subscriber does with an event name it doesn't know.

## A load run that lasts hours

`test/sync/load/load.sh` takes about two minutes. Tables never leave the server's registry, so
the question it can't answer is what a server holds after a day of tables coming and going.
`LOAD_PHASE_MS` stretches the drag phase; opening and leaving tables over and over needs a phase of its own.

- **Learn:** memory per abandoned table. The short run's memory didn't come back down after
  everyone left (`FINDINGS.md`, "The load baseline").
